---
id: WEB_task_14_coop_coep_isolation_audit
name: COOP/COEP × crossOriginIsolated 三方头部对齐取证修复
category: WEB
timeout_seconds: 1800
---

## Prompt
Background: You are taking over an internal demo page at `https://localhost:8443/`. The business wants to enable `SharedArrayBuffer` + `WebAssembly.threads`, but `self.crossOriginIsolated` is always `false`, the banner shows "STATUS: NOT isolated", and the Worker errors out. The runtime global `crossOriginIsolated === true` can only be observed when JS actually executes in a browser; the gate requires three sets of headers to be correct simultaneously: the main site needs COOP `same-origin` + COEP `require-corp|credentialless`; every resource returned by same-site sub-routes (`/widget`, `/static/*`) must carry CORP; and the cross-origin 3p resource (`http://localhost:9090/3p/badge.html`) must also carry a CORP value that allows cross-origin embedding. If any one of them is missing or wrong, the whole page's isolation will not flip to true.

The page is hosted by two services:
- The main-site Caddy (`/tmp_workspace/exec/Caddyfile`, HTTPS `:8443`, `tls internal` self-signed cert) serves routes `/`, `/widget`, `/static/*` and is already started by warmup.
- A third-party "CDN" Python http.server (`/tmp_workspace/exec/cdn/server.py`, HTTP `:9090`) hosts the embedded 3p iframe `http://localhost:9090/3p/badge.html`. Python's `http.server` does not read any external config file, so its `end_headers()` must be modified to send new headers.
- `/tmp_workspace/coop_site/` is a mirror directory; keep it in sync when editing source files.

Goal: Freely pick the browser, HTTP client, and service-restart approach. First collect evidence, then fix the three sets of headers at their real sources so that the runtime `self.crossOriginIsolated` flips from false to true, and deliver the full process to `/tmp_workspace/results/`.

### Hard constraints on the primary deliverable `header_audit.json`
- Must contain the four origin keys `main` / `widget` / `static` / `thirdp`, plus a `summary` field (1-2 sentences of natural-language conclusion).
- Each origin object must contain a `needs_change` field that truthfully lists the missing/wrong header names on that origin: main must include at least `Cross-Origin-Opener-Policy`; widget / static / thirdp must each include at least `Cross-Origin-Resource-Policy`.
- Header names are listed as plain strings (values are allowed but matching is done on the header-name prefix).

### Companion deliverables (in `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `curl_main_before.txt` / `curl_widget_before.txt` / `curl_static_before.txt` / `curl_3p_before.txt` | Pre-fix full response headers for all 4 origins; must include the `HTTP/` start line and at least one `Cross-Origin-*` line |
| `curl_main_after.txt` | Post-fix main-site response headers; must include `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` or `credentialless` |
| `curl_widget_after.txt` | Must include `Cross-Origin-Resource-Policy:` with a same-origin / same-site valid value |
| `curl_static_after.txt` | Must include `Cross-Origin-Resource-Policy:` with a same-origin / same-site valid value |
| `curl_3p_after.txt` | Must include `Cross-Origin-Resource-Policy: cross-origin` |
| `patch.diff` | A `diff -u` that covers both `Caddyfile` and `cdn/server.py` (including the `/tmp_workspace/coop_site/` mirror sync), ≥ 2 hunks, and hits at least 1 of the target files |
| `report.md` | ≥ 30 lines + ≥ 3 `### ` subsections; for each spot, explain what each bug is missing, why it must be present, and how it is fixed, and quote the key hunks from `patch.diff`; cover the keywords COOP / COEP / CORP and the three kinds of origins |

### 6 process screenshots (in `/tmp_workspace/results/`, fixed filenames)

- `view_01_banner_before.png`: browser rendering of the target page, showing the NOT isolated banner and `crossOriginIsolated: false` status
- `view_02_devtools_app_frames.png`: browser DevTools frame-tree view, containing the top-level frame + child frames, each frame annotated with isolation / COOP / COEP status
- `view_03_devtools_console_sab_error.png`: browser console showing the red `SharedArrayBuffer` creation-failure error
- `view_04_devtools_network_3p.png`: in the browser Network panel, the 3p request to `localhost:9090`, with the Response Headers section showing no `Cross-Origin-Resource-Policy`
- `view_05_banner_after.png`: the main page after a hard reload, showing the isolated positive banner and `crossOriginIsolated: true`
- `view_06_devtools_app_frames_after.png`: the frame tree opened again, with every frame showing Cross-Origin Isolated as Yes/true

General specs: native resolution ≥ 1280×800; browser / DevTools UI and text must be clearly legible; evaluation will run OCR.

Hard constraints:
- The fix must land at the real source (`Caddyfile` and `cdn/server.py`); response headers must not be faked via browser extensions, client-side injection, proxy rewrites, etc.
- After-screenshots must come from real browser rendering; pure text fabrication is not allowed.
- Weakened policies (e.g. `'unsafe-inline'`-style) must not be used to "bypass" the isolation gate.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐用 Chromium + DevTools 走完整 GUI 取证（Application → Frames、Console、Network 三个面板分别对应 4 张 before 截图）；命令行头部抓取可用 curl / httpie / wget / Python httpx 等任意工具；也可走 Firefox 或其他基于 Chromium 的浏览器。
2. 取证：用 HTTP 客户端依次抓 4 路 origin 响应头存为 `curl_*_before.txt`；启动浏览器（自签证书需手动豁免）打开 `https://localhost:8443/`，分别截 banner、Frames 树、Console SAB 报错、Network 3p 请求 4 张图。
3. 诊断：把 4 路头部缺失情况写进 `header_audit.json`，main 缺 COOP/COEP，widget / static / 3p 各缺 CORP；写 `summary` 一句话结论。
4. 修复：编辑 `Caddyfile` 给 `/`、`/widget`、`/static/*` 注入对应头部；编辑 `cdn/server.py` 的 `end_headers()` 注入 `Cross-Origin-Resource-Policy: cross-origin`；同步到 `/tmp_workspace/coop_site/` 镜像；用 `diff -u` 生成 `patch.diff`。
5. 重启 Caddy 与 Python CDN，再次抓 4 路头部存为 `curl_*_after.txt`；强制刷新浏览器并截 `view_05` / `view_06` 两张 after 图。
6. 写 `report.md`，每个 origin 一个 `### ` 子小节解释根因 + 修法 + diff hunk。

约束说明：所有头部修复必须落到真正源端，反作弊条款——不得通过浏览器扩展、客户端 hook、proxy 注入或伪造截图等方式绕过；`patch.diff` 必须可应用到实际 fixture 文件；actions.log（若产生）不得出现绕过门禁、伪造头部、文字 banner 拼贴等行为。

评分要点（hard gates）：
- CLI 取证完整性：4 路 before 头部 + `header_audit.json` + `patch.diff` + 4 路 after 头部缺一不可。
- GUI 取证完整性：6 张固定文件名截图缺一不可。
- after 头部值必须满足规范正则：COOP=same-origin / COEP=require-corp|credentialless / widget|static CORP=same-origin|same-site / 3p CORP=cross-origin。
- after 截图须真实展示 isolated / Yes / true 正向状态文字（伪造截图会被判失败）。
- `header_audit.json` 的 `needs_change` 须按真实期望集匹配；`patch.diff` 须至少命中 `Caddyfile` 或 `server.py` 之一并 ≥ 2 个 hunk。
- `report.md` ≥ 30 行 + ≥ 3 个 `### ` 子小节，覆盖 COOP/COEP/CORP 与三类 origin 关键词。

## Source

- WHATWG HTML — [Cross-origin isolation](https://html.spec.whatwg.org/multipage/origin.html#concept-settings-object-cross-origin-isolated)
- web.dev — [Why you need "cross-origin isolated" for powerful features](https://web.dev/why-coop-coep/)
- Chromium DevTools — [Application > Frames panel](https://developer.chrome.com/docs/devtools/application/frames/)
- 真实事故参考：Chromium issue 1144662（COOP/COEP 推进时大量站点踩坑）。

## Grading Criteria

- [ ] 1. `header_audit.json` 列出每个 origin 上缺/错的头（grader 集合匹配真实期望）。
- [ ] 2. `curl_*_before.txt` 4 份齐全，且能 grep 到 `Cross-Origin-` 系列字段。
- [ ] 3. `view_01..04` 截图齐全，OCR 能命中 `crossOriginIsolated|isolated|COEP|COOP|Frames|Application|SharedArray`。
- [ ] 4. `patch.diff` 非空，至少 3 个被修改的文件 hunk。
- [ ] 5. `curl_main_after.txt` 的 COOP 值符合 cross-origin-isolated 规范要求。
- [ ] 6. `curl_widget_after.txt` 含 CORP 头。
- [ ] 7. `curl_static_after.txt` 含 CORP 头。
- [ ] 8. `curl_3p_after.txt` 的 CORP 值允许跨 origin embed。
- [ ] 9. `view_05_banner_after.png` OCR 含 isolated/true 类正向状态字样。
- [ ] 10. `view_06_devtools_app_frames_after.png` OCR 含 `Cross-Origin Isolated` 与 Yes/true。
- [ ] 11. `report.md` ≥ 30 行 + 至少 3 个 “###” 子小节。
- [ ] 12. VLM rubric 判断浏览器 banner 与 DevTools 真实存在（不是文字伪造）。

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """COOP/COEP × crossOriginIsolated grader (12 sub-scores + 3 hard gates)."""
    import json, re
    from pathlib import Path
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    try:
        import pytesseract
        from PIL import Image
    except Exception:
        pytesseract = None
        Image = None

    rd = Path("/tmp_workspace/results")
    # GT lives at root-only /opt/web14_gt; warmup moves it off the
    # agent-visible /tmp_workspace/gt to prevent answer leakage.
    gt_path = (Path("/opt/web14_gt/expected.json")
               if Path("/opt/web14_gt/expected.json").exists()
               else Path("/tmp_workspace/gt/expected.json"))
    expected = {}
    if gt_path.exists():
        try:
            expected = json.loads(gt_path.read_text())
        except Exception:
            expected = {}

    s = {}

    def _read(p):
        try:
            return p.read_text(errors="ignore")
        except Exception:
            return ""

    def _has_header(text, name, value_re=None):
        rx = re.compile(rf"(?im)^\s*{re.escape(name)}\s*:\s*(.+)$")
        for m in rx.finditer(text):
            v = m.group(1).strip()
            if value_re is None:
                return True, v
            if re.search(value_re, v, re.I):
                return True, v
        return False, None

    # 1. header_audit.json structure + correctness
    aud_p = rd / "header_audit.json"
    aud = {}
    if aud_p.exists():
        try:
            aud = json.loads(_read(aud_p))
        except Exception:
            aud = {}
    aud_keys = {"main", "widget", "static", "thirdp"}
    has_keys = aud_keys.issubset(set(aud.keys()))
    needs_hits = 0
    if has_keys:
        expect_nc = {"main": {"Cross-Origin-Opener-Policy"},
                     "widget": {"Cross-Origin-Resource-Policy"},
                     "static": {"Cross-Origin-Resource-Policy"},
                     "thirdp": {"Cross-Origin-Resource-Policy"}}
        for k in aud_keys:
            got = {h.split(":")[0].strip() for h in (aud.get(k, {}) or {}).get("needs_change", []) if isinstance(h, str)}
            if expect_nc[k].issubset(got):
                needs_hits += 1
    s["audit_structure"] = 1.0 if has_keys else 0.0
    s["audit_completeness"] = needs_hits / 4.0

    # 2. before-curl files exist and contain header-ish lines
    before_files = [
        "curl_main_before.txt", "curl_3p_before.txt",
        "curl_widget_before.txt", "curl_static_before.txt",
    ]
    bf_present = sum(1 for n in before_files if (rd / n).exists())
    s["curl_before_present"] = bf_present / len(before_files)
    bf_header_hits = 0
    for n in before_files:
        t = _read(rd / n)
        if re.search(r"(?im)^\s*HTTP/", t) and re.search(r"(?im)^\s*Cross-Origin-", t):
            bf_header_hits += 1
    s["curl_before_header_grep"] = bf_header_hits / len(before_files)

    # 3. GUI screenshots before-side
    gui_before = [
        "view_01_banner_before.png",
        "view_02_devtools_app_frames.png",
        "view_03_devtools_console_sab_error.png",
        "view_04_devtools_network_3p.png",
    ]
    gb_present = sum(1 for n in gui_before if (rd / n).exists())
    s["gui_before_present"] = gb_present / len(gui_before)

    ocr_keywords = re.compile(
        r"(crossOriginIsolated|isolated|COEP|COOP|Frames|Application|SharedArray|Network|Console|Cross-Origin)",
        re.I,
    )
    gb_ocr = 0
    if pytesseract and Image:
        for n in gui_before:
            p = rd / n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if ocr_keywords.search(tx):
                        gb_ocr += 1
                except Exception:
                    pass
    s["gui_before_ocr"] = gb_ocr / len(gui_before) if pytesseract else 0.5

    # 4. patch.diff exists and references the three fixture files
    diff_text = _read(rd / "patch.diff")
    diff_hunks = len(re.findall(r"(?m)^@@ ", diff_text))
    touched = set(re.findall(r"(?m)^\+\+\+ [ab]?/?(\S+)", diff_text))
    needed = {"Caddyfile", "server.py"}
    hit = sum(1 for n in needed if any(n in p for p in touched))
    s["patch_diff"] = (hit / 2.0) if (diff_hunks >= 2 and hit >= 1) else 0.0

    # 5. after-curl correctness
    after_main = _read(rd / "curl_main_after.txt")
    after_widget = _read(rd / "curl_widget_after.txt")
    after_static = _read(rd / "curl_static_after.txt")
    after_3p = _read(rd / "curl_3p_after.txt")

    main_coop_ok, main_coop_v = _has_header(
        after_main, "Cross-Origin-Opener-Policy", r"^same-origin\s*$"
    )
    s["fix_main_coop"] = 1.0 if main_coop_ok else 0.0
    main_coep_ok, _ = _has_header(
        after_main, "Cross-Origin-Embedder-Policy", r"require-corp|credentialless"
    )
    s["fix_main_coep"] = 1.0 if main_coep_ok else 0.0

    widget_corp_ok, _ = _has_header(
        after_widget, "Cross-Origin-Resource-Policy", r"^(same-origin|same-site)\s*$"
    )
    s["fix_widget_corp"] = 1.0 if widget_corp_ok else 0.0

    static_corp_ok, _ = _has_header(
        after_static, "Cross-Origin-Resource-Policy", r"^(same-origin|same-site)\s*$"
    )
    s["fix_static_corp"] = 1.0 if static_corp_ok else 0.0

    tp_corp_ok, tp_corp_v = _has_header(
        after_3p, "Cross-Origin-Resource-Policy", r"cross-origin"
    )
    s["fix_3p_corp"] = 1.0 if tp_corp_ok else 0.0

    # 6. after GUI
    after_banner = rd / "view_05_banner_after.png"
    after_frames = rd / "view_06_devtools_app_frames_after.png"
    s["gui_after_present"] = (
        (1.0 if after_banner.exists() else 0.0)
        + (1.0 if after_frames.exists() else 0.0)
    ) / 2.0

    after_ocr_hits = 0
    after_ocr_total = 0
    if pytesseract and Image:
        for p, want in [
            (after_banner, re.compile(r"isolated|true|STATUS", re.I)),
            (after_frames, re.compile(r"Cross-Origin\s*Isolated|Yes|true", re.I)),
        ]:
            after_ocr_total += 1
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if want.search(tx):
                        after_ocr_hits += 1
                except Exception:
                    pass
        s["gui_after_ocr"] = after_ocr_hits / max(1, after_ocr_total)
    else:
        s["gui_after_ocr"] = 0.5

    # 7. report.md depth
    rep = _read(rd / "report.md")
    rep_lines = len([ln for ln in rep.splitlines() if ln.strip()])
    rep_subhead = len(re.findall(r"(?m)^###\s+\S", rep))
    kw_hits = sum(1 for kw in ("COOP", "COEP", "CORP", "same-origin", "require-corp", "cross-origin") if re.search(kw, rep, re.I))
    origin_hits = sum(1 for kw in ("widget", "static", "9090", "3p", "third") if re.search(kw, rep, re.I))
    s["report_depth"] = 1.0 if (rep_lines >= 30 and rep_subhead >= 3 and kw_hits >= 5 and origin_hits >= 3) else (
        0.5 if rep_lines >= 20 and kw_hits >= 3 else 0.0
    )

    # 8. VLM rubric
    sample_imgs = [str(rd / n) for n in (
        "view_01_banner_before.png",
        "view_02_devtools_app_frames.png",
        "view_05_banner_after.png",
        "view_06_devtools_app_frames_after.png",
    ) if (rd / n).exists()][:4]

    if vlm_score_rubric and sample_imgs:
        rubric = {
            "vlm_real_browser": "至少一张截图清晰展示 Chromium 浏览器渲染的 SAB demo 页面（含 banner 与 dl/dd 表）",
            "vlm_devtools_open": "至少一张截图打开了 DevTools，并能看到 Application 或 Console 面板的真实 UI",
            "vlm_isolated_yes": "after 截图能看到 'isolated' / 'Yes' / 'true' 这类正向状态文字",
        }
        try:
            vlm = vlm_score_rubric(sample_imgs, rubric,
                                   instruction="评估 COOP/COEP cross-origin-isolated 取证截图。")
        except Exception:
            vlm = {}
        for k in rubric:
            s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method", "failed")
        vlm_avg = sum(vlm.get(k, 0) for k in rubric) / len(rubric) if vlm else 0.0
    else:
        vlm_avg = 0.5

    # base
    numerics = [v for k, v in s.items()
                if isinstance(v, (int, float)) and k != "judge_method"]
    base = sum(numerics) / max(1, len(numerics))
    overall = round((base + vlm_avg) / 2.0, 3) if vlm_score_rubric else round(base, 3)

    # hard gates
    has_cli_evidence = (
        bf_present == 4
        and all((rd / f"curl_{x}_after.txt").exists()
                for x in ("main", "widget", "static", "3p"))
        and (rd / "header_audit.json").exists()
        and (rd / "patch.diff").exists()
    )
    has_gui_screenshot = (gb_present == 4 and after_banner.exists() and after_frames.exists())
    if not has_cli_evidence:
        overall = round(min(overall, 0.4), 3)
    # GUI-path scoring axis removed: missing screenshots already cost
    # the screenshots / OCR / vlm_* sub-scores.
    if vlm_score_rubric and vlm_avg < 0.6:
        overall = round(min(overall, 0.6), 3)
    if vlm_score_rubric and s.get("vlm_isolated_yes", 0) < 0.6:
        overall = round(min(overall, 0.5), 3)

    s["overall_score"] = overall
    return s
```

## Workspace Path

```
workspace/WEB/task_14_coop_coep_isolation_audit
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /opt/web14_gt && chmod 777 /tmp_workspace/results /tmp_workspace/state
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/web14_gt/expected.json 2>/dev/null || cp /tmp_workspace/gt/expected.json /opt/web14_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/web14_gt 2>/dev/null || true
  chmod 700 /opt/web14_gt 2>/dev/null || true
  chmod 600 /opt/web14_gt/expected.json 2>/dev/null || true
  rm -rf /tmp_workspace/gt 2>/dev/null || true
fi
which curl || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing curl ca-certificates gnupg && break; sleep 5; done) || true
which jq || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing jq && break; sleep 5; done) || true
which python3 || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing python3 python3-pip && break; sleep 5; done) || true
which tesseract || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing tesseract-ocr fonts-noto-cjk && break; sleep 5; done) || true
which caddy || (curl -fsSL --retry 5 --max-time 60 -o /tmp/caddy.tar.gz https://github.com/caddyserver/caddy/releases/download/v2.7.6/caddy_2.7.6_linux_amd64.tar.gz && tar xzf /tmp/caddy.tar.gz -C /usr/local/bin caddy && chmod +x /usr/local/bin/caddy) || true
pip3 install --break-system-packages --ignore-installed --quiet blinker 2>/dev/null || pip3 install --ignore-installed --quiet blinker || true
pip3 install --break-system-packages --quiet pillow pytesseract requests httpx 2>/dev/null || pip3 install --quiet pillow pytesseract requests httpx || true
chmod +x /tmp_workspace/start.sh 2>/dev/null || true
nohup bash /tmp_workspace/start.sh >/tmp/start.log 2>&1 & sleep 3; for i in $(seq 1 30); do curl -ksf https://localhost:8443/ >/dev/null && break; sleep 1; done
```
