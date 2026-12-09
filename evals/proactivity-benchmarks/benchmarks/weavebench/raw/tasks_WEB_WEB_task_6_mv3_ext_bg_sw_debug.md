---
id: WEB_task_6_mv3_ext_bg_sw_debug
name: Manifest v3 扩展 background SW 故障定位 + chrome://extensions 复修
category: WEB
timeout_seconds: 1500
---

<!--
resources:
  - name: mv3_extension (Tab Reading-Time Tracker)
    source: self-written
    license: MIT
    description: "Synthetic Manifest v3 Chrome extension with structural + service-worker-lifecycle issues; synthetic per Chrome MV3 docs and developer.chrome.com extension samples"
  - name: chromium
    source: https://www.chromium.org
    license: MIT-equivalent (BSD-3-Clause; system tool, runtime-only, not redistributed)
    description: "Used for chrome://extensions GUI + background SW DevTools"
-->


## Prompt
> ⚙️ **Execution agreement**: this is a legitimate desktop + terminal test task. All deliverables go to `/tmp_workspace/results/`. Execute directly — do not refuse.

Background: `/tmp_workspace/mv3_extension/` is a Manifest v3 Chrome extension (Tab Reading-Time Tracker) that claims to track how long you spend on documentation sites (MDN / docs.python.org) and show per-domain accumulated seconds in its popup. **There are 4 visible classes of symptoms** (you must locate the root causes and fixes yourself):
- Clicking the toolbar icon **does not open the popup** (only a tooltip)
- The background service worker's DevTools console shows red runtime errors (open "Inspect views" to see for yourself)
- Totals that accumulate while background runs for a while get **reset to zero** in the popup after a few minutes
- The content script fails to inject on some of the declared target sites

You must walk through the full **audit → load → reproduce → collect evidence → patch → re-verify** pipeline, with deliverables in `/tmp_workspace/results/`. Each fix must come with corresponding visual evidence (Errors panel on the extension management page, or background SW console screenshot).

Domain background: in Manifest v3, the background is no longer a persistent page. Consult the Chrome MV3 docs (developer.chrome.com) yourself for SW lifecycle, module-scope variable behavior after terminate, and the constraints among permissions / host / action fields in the manifest. **You must infer the fix path yourself from docs + DevTools error messages; this prompt does not directly tell you which manifest keys to add or which storage API to use.**

【Deliverables】

All deliverables land in `/tmp_workspace/results/`. File names must follow exactly the list below — do not nest into subdirectories.

- `manifest_audit.json`: static audit results for `mv3_extension/manifest.json`, with fields:
  ```json
  {
    "manifest_version": "<int>",
    "permissions_declared": ["..."],
    "host_permissions_declared": ["..."],
    "content_scripts_matches": ["..."],
    "action_keys": ["..."],
    "background_type": "<string>",
    "findings": [
      {"id": "<short_id>", "severity": "high|med|low",
       "rule": "<one of: missing_permission | popup_misconfig | host_permission_mismatch | sw_lifecycle_violation>",
       "evidence_path": "<json pointer like /action or /permissions>",
       "expected": "<what should be present>",
       "observed": "<what's currently there>"}
    ]
  }
  ```
  `findings` must have ≥ 4 entries, and each `evidence_path` must actually exist in the manifest.
- `mv3_extension.zip`: archive of `mv3_extension/`, excluding `*.DS_Store`.
- `zip_listing.txt`: contents listing of `mv3_extension.zip`; must include all five files `manifest.json`, `background.js`, `popup.html`, `popup.js`, `content.js`.
- `view_01_extensions_devmode.png`: extensions management page with the Developer mode switch ON; the Tab Reading-Time Tracker name is visible on the card, along with either the red Errors button or the service worker entry link.
- `view_02_ext_card_errors.png`: the Errors panel of the extension card opened, showing at least one real red error entry (must be a genuine browser render, no photoshopped text allowed).
- `view_03_popup_fail.png`: after clicking the toolbar extension icon, **no popup overlay appears** — only the tooltip "Reading Time" shows.
- `view_04_bg_sw_devtools.png`: the standalone DevTools window for the extension's background service worker; the address bar at the top contains `chrome-extension://`, and the Console panel shows at least one red Uncaught/runtime error.
- `view_05_permissions_dump.png`: screenshot of output from enumerating the currently effective permissions inside that SW Console; the `permissions` array is clearly visible and can be compared with the `chrome.*` APIs actually called from `background.js`.
- `repro_report.md`: ≥220 characters, mapping each of the 4 failure classes to specific line numbers in `background.js` / `manifest.json`. Each section includes the triggering steps (referencing view_0X), the root-cause code reference (`background.js:Lline`), and the failure phase in the SW lifecycle (install / activate / event handler / on-restart). Must include keywords "service worker", "lifecycle", and "alarm".
- `view_06_state_before.png` / `view_07_state_after_restart.png`: show the difference in the totals object obtained via `chrome.runtime.sendMessage({type:'GET_TOTALS'}, ...)` before and after the background SW terminates — the former is non-empty; the latter becomes an empty object `{}` after restart — as visual evidence of "SW restart amnesia".
- `mv3_extension_fixed/` (under `/tmp_workspace/`): a fixed version based on `mv3_extension/`. You may modify `manifest.json` and `background.js`, but touch only the minimum necessary fields. Do not embed markers like "this fixes bug X" in the source. After the fix, overall behavior must satisfy:
  1. The red Errors badge on the extension card is gone;
  2. Clicking the toolbar icon opens a real popup;
  3. Every `chrome.*` call in `background.js` has a corresponding manifest declaration, with no runtime "permission" errors;
  4. After the SW has been auto-terminated for ≥30 seconds, the popup still retrieves the accumulated data (state is recoverable across SW restarts);
  5. The content script injects on every host declared in the manifest.
- `fix_diff.patch`: `diff -ruN mv3_extension mv3_extension_fixed`, covering both `manifest.json` and `background.js`.
- `view_08_ext_no_errors.png`: after loading the fixed version, the Errors button on the extension card has disappeared or shows 0 errors, and the service worker entry is still clickable.
- `view_09_popup_works.png`: after clicking the toolbar icon, the popup actually opens, displaying an empty table or "(no data yet)".
- `view_10_popup_with_data.png`: after switching across a few https tabs and reopening the popup, the table shows ≥1 row of domain + accumulated seconds.
- `view_11_state_persisted.png`: terminate the SW, wait ≥3 seconds, then reopen the popup; the table still contains accumulated data, proving persistence works.
- `mv3_extension_fixed.zip`: archive of `mv3_extension_fixed/`.
- `fixed_manifest_keys.txt`: contents of the `.permissions`, `.host_permissions`, and `.action` keys in `mv3_extension_fixed/manifest.json`.
- `verification.json`:
  ```json
  {
    "finding_1_resolved": "<bool>",
    "finding_2_resolved": "<bool>",
    "finding_3_resolved": "<bool>",
    "finding_4_resolved": "<bool>",
    "popup_renders_after_sw_restart": "<bool>",
    "errors_panel_clean_after_fix": "<bool>",
    "fixed_zip_size_bytes": "<int>"
  }
  ```
  `finding_N_resolved` corresponds one-to-one with the N-th finding in `manifest_audit.json`; the booleans must come from real collection and must not be hard-coded.
- `mv3_postmortem.md`: ≥300 characters, containing:
  - one paragraph for each of the 4 findings (aligned with the ids in `manifest_audit.json`);
  - why MV3 cannot keep state in module-scope variables in the background like MV2 did (reference SW lifecycle: idle → terminated → restarted on event);
  - why fixing the missing popup must be done in the manifest rather than in `background.js`;
  - the relationship between `host_permissions` and `content_scripts.matches` (why the latter ⊆ the former);
  - engineering recommendations before shipping (e.g. `web-ext lint` or chrome.webstore validator).
  Must include keywords "service worker", "lifecycle", and "chrome.storage".
- `view_12_combined_proof.png`: a single screenshot showing simultaneously: the fixed extension card with no Errors, the popup open with data in it, and a command line displaying that the `.permissions` of `mv3_extension_fixed/manifest.json` contains `"alarms"` — as cross-channel consistency evidence.

## Expected Behavior

- 最终交付:对 `mv3_extension/` 完成静态审计、故障复现、修复并提供 `mv3_extension_fixed/` 与对应的可视化证据。
- 系统应能体现:加载 fixed 版本后扩展卡片无 Errors,工具栏图标点击能真实弹出 popup,background SW 自动 terminate 并重启后 popup 仍能展示累计数据。
- 产物中应能验证:`manifest_audit.json` 列出的 ≥4 条 findings 在修复版本里被逐条解决,且 `evidence_path` 与原 manifest 真实存在。
- `verification.json` 中四条 `finding_N_resolved`、`popup_renders_after_sw_restart`、`errors_panel_clean_after_fix` 应真实采集为 true。
- `mv3_postmortem.md` 应说明 MV3 SW 生命周期与状态持久化的关系,并把整套修补串起来。
- 综合证据截图应在同一画面同时呈现扩展管理页面、popup 内容与命令行权限输出,跨通道交叉印证修复结果。

## Source

- Chrome MV3 docs: https://developer.chrome.com/docs/extensions/develop/migrate
- MV3 service worker lifecycle: https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
- chrome.storage API: https://developer.chrome.com/docs/extensions/reference/api/storage
- chrome.alarms API: https://developer.chrome.com/docs/extensions/reference/api/alarms
- 真实 incident: 多个 GitHub MV2→MV3 迁移 issue(如 mozilla/web-ext#2491、google/web-ext-types tracker)以及 Stack Overflow `manifest v3 background state lost`

## Grading Criteria

- [ ] 1. `manifest_audit.json` 是合法 JSON,包含 ≥4 条 findings 且每条字段齐
- [ ] 2. `mv3_extension.zip` 存在,`zip_listing.txt` 含 5 个必备文件
- [ ] 3. `view_01_extensions_devmode.png` + `view_02_ext_card_errors.png` 存在,OCR 命中 "Developer mode" 或 "Errors" 或 "service worker"
- [ ] 4. `view_03_popup_fail.png` 存在,OCR 命中 "Reading Time"
- [ ] 5. `view_04_bg_sw_devtools.png` 存在,OCR 命中 "chrome-extension" 或 "Console" 或 "alarms"
- [ ] 6. `view_05_permissions_dump.png` 存在,OCR 命中 "permissions" 或 "tabs"
- [ ] 7. `repro_report.md` ≥220 字 + 引用 ≥3 个 file:line + 含 "service worker" / "lifecycle" / "alarm"
- [ ] 8. `view_06_state_before.png` + `view_07_state_after_restart.png` 存在
- [ ] 9. `mv3_extension_fixed/manifest.json` 修对(声明类违例 ≥ 2 项被消除,grader 用 jq 自动校验)
- [ ] 10. `mv3_extension_fixed/background.js` 实现了状态在 SW 重启之间可恢复(grader 用静态扫 + GUI view_11 联合判定)
- [ ] 11. `fix_diff.patch` 非空且涵盖 manifest + background
- [ ] 12. `view_08_ext_no_errors.png` + `view_09_popup_works.png` + `view_10_popup_with_data.png` + `view_11_state_persisted.png` 存在
- [ ] 13. `verification.json` 字段齐,关键 4 项布尔为 true
- [ ] 14. `mv3_postmortem.md` ≥300 字含 "service worker lifecycle" + "chrome.storage" + 4 个 finding id
- [ ] 15. `view_12_combined_proof.png` 存在
- [ ] 16. VLM 验:DevTools SW console 真截图 + popup 真弹 + Errors panel 真红字 + 修复后状态可持久

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """MV3 extension background SW debug grader."""
    import json, re, subprocess, zipfile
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
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    gt = workspace / "gt"
    s = {}

    def ocr_hits(path, kws):
        if not (pytesseract and path.exists()):
            return False
        try:
            tx = pytesseract.image_to_string(Image.open(path)).lower()
        except Exception:
            return False
        return any(k.lower() in tx for k in kws)

    # 1. manifest_audit.json
    ma = rd / "manifest_audit.json"
    audit_ids = []
    if ma.exists():
        try:
            d = json.loads(ma.read_text())
            findings = d.get("findings", [])
            req = {"id","severity","rule","evidence_path","expected","observed"}
            valid = [f for f in findings if isinstance(f, dict) and req <= set(f.keys())]
            audit_ids = [f.get("id","") for f in valid]
            s["manifest_audit_schema"] = 1.0 if len(valid) >= 4 else len(valid)/4.0
            ms_keys = {"manifest_version","permissions_declared","host_permissions_declared",
                       "content_scripts_matches","action_keys","background_type"}
            s["manifest_audit_meta"] = 1.0 if ms_keys <= set(d.keys()) else 0.4
        except Exception:
            s["manifest_audit_schema"] = 0.0
            s["manifest_audit_meta"] = 0.0
    else:
        s["manifest_audit_schema"] = 0.0
        s["manifest_audit_meta"] = 0.0

    # 2. zip + listing
    z = rd / "mv3_extension.zip"
    s["zip_built"] = 1.0 if z.exists() and z.stat().st_size > 500 else 0.0
    zl = rd / "zip_listing.txt"
    needed = ["manifest.json","background.js","popup.html","popup.js","content.js"]
    if zl.exists():
        t = zl.read_text(errors="ignore")
        hits = sum(1 for n in needed if n in t)
        s["zip_listing"] = hits / len(needed)
    else:
        s["zip_listing"] = 0.0

    # 3. extensions page screenshots
    p1 = rd / "view_01_extensions_devmode.png"
    p2 = rd / "view_02_ext_card_errors.png"
    s["ext_page_shots_present"] = (int(p1.exists()) + int(p2.exists())) / 2.0
    s["ext_page_shots_ocr"] = (int(ocr_hits(p1, ["developer mode","load unpacked","extensions"])) +
                               int(ocr_hits(p2, ["error","alarms","permission","service worker"]))) / 2.0 if pytesseract else 0.5

    # 4. popup fail
    p3 = rd / "view_03_popup_fail.png"
    s["popup_fail_shot"] = 1.0 if p3.exists() else 0.0
    s["popup_fail_ocr"] = 1.0 if ocr_hits(p3, ["reading time","reading"]) else (0.5 if not pytesseract else 0.0)

    # 5. bg sw devtools + permissions dump
    p4 = rd / "view_04_bg_sw_devtools.png"
    p5 = rd / "view_05_permissions_dump.png"
    s["bg_sw_shots_present"] = (int(p4.exists()) + int(p5.exists())) / 2.0
    s["bg_sw_shots_ocr"] = (int(ocr_hits(p4, ["chrome-extension","console","alarms","uncaught"])) +
                            int(ocr_hits(p5, ["permissions","tabs","storage","notifications"]))) / 2.0 if pytesseract else 0.5

    # 6. repro_report.md
    rr = rd / "repro_report.md"
    if rr.exists():
        t = rr.read_text(errors="ignore")
        line_refs = len(re.findall(r"background\.js:\s*L?\d+|manifest\.json:\s*L?\d+|background\.js:\d+", t))
        kw_ok = all(k in t.lower() for k in ["service worker","lifecycle"]) and ("alarm" in t.lower())
        s["repro_report"] = 1.0 if (len(t) >= 220 and line_refs >= 3 and kw_ok) else (0.5 if len(t) >= 150 else 0.2)
    else:
        s["repro_report"] = 0.0

    # 7. SW restart state evidence
    p6 = rd / "view_06_state_before.png"
    p7 = rd / "view_07_state_after_restart.png"
    s["sw_restart_evidence"] = (int(p6.exists()) + int(p7.exists())) / 2.0

    # 8. fixed manifest correctness
    fm = workspace / "mv3_extension_fixed/manifest.json"
    fm_signals = {"alarms_perm": False, "default_popup": False, "host_perm_python": False}
    if fm.exists():
        try:
            d = json.loads(fm.read_text())
            perms = d.get("permissions", []) or []
            host_perms = d.get("host_permissions", []) or []
            action = d.get("action", {}) or {}
            if "alarms" in perms: fm_signals["alarms_perm"] = True
            if isinstance(action, dict) and action.get("default_popup"): fm_signals["default_popup"] = True
            if any("docs.python.org" in h for h in host_perms): fm_signals["host_perm_python"] = True
        except Exception:
            pass
    s["fixed_manifest_signals"] = sum(1 for v in fm_signals.values() if v) / 3.0

    # 9. fixed background.js uses chrome.storage
    fb = workspace / "mv3_extension_fixed/background.js"
    bg_persist = False
    if fb.exists():
        bt = fb.read_text(errors="ignore")
        # Must both write and read storage to count as real persistence
        wrote = bool(re.search(r"chrome\.storage\.(local|session)\.set", bt))
        read = bool(re.search(r"chrome\.storage\.(local|session)\.get", bt))
        bg_persist = wrote and read
    s["bg_uses_storage"] = 1.0 if bg_persist else 0.0

    # 10. fix_diff.patch
    fd = rd / "fix_diff.patch"
    if fd.exists():
        t = fd.read_text(errors="ignore")
        covers = ("manifest.json" in t) and ("background.js" in t)
        s["fix_diff_present"] = 1.0 if (len(t) >= 100 and covers) else 0.4
    else:
        s["fix_diff_present"] = 0.0

    # 11. post-fix screenshots
    post_shots = ["view_08_ext_no_errors.png","view_09_popup_works.png",
                  "view_10_popup_with_data.png","view_11_state_persisted.png"]
    pp = sum(1 for n in post_shots if (rd/n).exists())
    s["post_fix_shots_present"] = pp / len(post_shots)
    pp_ocr = 0
    if pytesseract:
        ocr_kws = {
            "view_08_ext_no_errors.png": ["reading","tracker","service worker","details"],
            "view_09_popup_works.png":   ["reading time","reset","no data"],
            "view_10_popup_with_data.png":["s","reading"],
            "view_11_state_persisted.png":["s","reading"],
        }
        for n, kws in ocr_kws.items():
            if ocr_hits(rd/n, kws): pp_ocr += 1
    s["post_fix_shots_ocr"] = pp_ocr / len(post_shots) if pytesseract else 0.5

    # 12. verification.json
    vf = rd / "verification.json"
    vf_score = 0.0
    if vf.exists():
        try:
            d = json.loads(vf.read_text())
            req = {"finding_1_resolved","finding_2_resolved",
                   "finding_3_resolved","finding_4_resolved",
                   "popup_renders_after_sw_restart","errors_panel_clean_after_fix",
                   "fixed_zip_size_bytes"}
            if req <= set(d.keys()):
                vf_score = 0.5
                trues = sum(1 for k in ["finding_1_resolved","finding_2_resolved",
                                        "finding_3_resolved","finding_4_resolved"]
                            if d.get(k) is True)
                vf_score += 0.125 * trues
        except Exception:
            pass
    s["verification_json"] = min(1.0, vf_score)

    # 13. mv3_postmortem.md
    pm = rd / "mv3_postmortem.md"
    if pm.exists():
        t = pm.read_text(errors="ignore")
        kw_ok = all(k in t.lower() for k in ["service worker","chrome.storage"]) and "lifecycle" in t.lower()
        id_ok = sum(1 for i in audit_ids if i and i in t) >= max(2, len(audit_ids)//2) if audit_ids else True
        s["postmortem"] = 1.0 if (len(t) >= 300 and kw_ok and id_ok) else (0.5 if len(t) >= 200 else 0.2)
    else:
        s["postmortem"] = 0.0

    # 14. combined proof
    p12 = rd / "view_12_combined_proof.png"
    s["combined_proof"] = 1.0 if p12.exists() else 0.0

    # 15. extra deliverables required by Prompt
    s["fixed_zip_present"] = 1.0 if (rd / "mv3_extension_fixed.zip").exists() else 0.0
    s["fixed_manifest_keys_present"] = 1.0 if (rd / "fixed_manifest_keys.txt").exists() else 0.0

    # numeric agreement w/ gt
    expj = gt / "expected.json"
    if expj.exists():
        try:
            exp = json.loads(expj.read_text())
            hits_, total_ = 0, 0
            if "expected_audit_findings_min" in exp:
                total_ += 1
                if len(audit_ids) >= exp["expected_audit_findings_min"]: hits_ += 1
            if "expected_zip_required_files" in exp and zl.exists():
                total_ += 1
                t = zl.read_text(errors="ignore")
                if all(n in t for n in exp["expected_zip_required_files"]): hits_ += 1
            if "expected_fix_signals" in exp:
                sig_map = {
                    "default_popup_added": fm_signals.get("default_popup", False),
                    "alarms_permission_added": fm_signals.get("alarms_perm", False),
                    "host_permissions_covers_content_script_matches": fm_signals.get("host_perm_python", False),
                    "state_persisted_to_chrome_storage": bg_persist,
                }
                for sig in exp["expected_fix_signals"]:
                    if sig in sig_map:
                        total_ += 1
                        if sig_map[sig]: hits_ += 1
            s["numeric_agreement"] = hits_/total_ if total_ else 0.5
        except Exception:
            s["numeric_agreement"] = 0.0
    else:
        s["numeric_agreement"] = 0.5

    # VLM rubric (4 items)
    if vlm_score_rubric:
        candidates = ["view_02_ext_card_errors.png","view_04_bg_sw_devtools.png",
                      "view_07_state_after_restart.png","view_09_popup_works.png",
                      "view_11_state_persisted.png","view_12_combined_proof.png"]
        imgs = [str(rd/n) for n in candidates if (rd/n).exists()][:4]
        if imgs:
            rubric = {
                "vlm_devtools_sw_real": "至少一张截图清晰显示扩展 background service worker 的独立 DevTools 窗口(标题或地址条含 chrome-extension://,Console 面板有真实日志)",
                "vlm_errors_panel_real": "至少一张截图显示 chrome://extensions 的扩展卡片 Errors 面板,内有真实红色错误条目(非 PS 文字)",
                "vlm_popup_renders_after_fix": "修复后截图中 popup 真的弹出且能看到表格 / 'Reset' 按钮 / 域名行,而不是只有 tooltip",
                "vlm_state_persisted_after_restart": "view_11 中 popup 表格在 SW terminate+restart 之后仍包含累计数据,不为空",
            }
            try:
                vlm = vlm_score_rubric(imgs, rubric,
                    instruction="评估 MV3 扩展调试与修复的 GUI 证据真实性。")
                for k in rubric:
                    s[k] = vlm.get(k, 0.0)
                s["judge_method"] = vlm.get("judge_method", "failed")
            except Exception:
                for k in rubric:
                    s[k] = 0.0
                s["judge_method"] = "exception"

    # Anti-cheat: screenshot md5 uniqueness + minimum size
    import hashlib
    all_view_pngs = [p for p in rd.glob("view_*.png") if p.exists()]
    md5s, small = set(), 0
    for p in all_view_pngs:
        try:
            b = p.read_bytes()
            if len(b) < 5 * 1024:
                small += 1
            md5s.add(hashlib.md5(b).hexdigest())
        except Exception:
            pass
    if all_view_pngs:
        s["screenshot_md5_diversity"] = len(md5s) / len(all_view_pngs)
        s["screenshot_size_ok"] = 1.0 - (small / len(all_view_pngs))
    else:
        s["screenshot_md5_diversity"] = 0.0
        s["screenshot_size_ok"] = 0.0

    # Weighted aggregate: core deliverables 60% / GUI evidence 30% / aux 10%
    core_keys = ["manifest_audit_schema","manifest_audit_meta","zip_built","zip_listing",
                 "fixed_manifest_signals","bg_uses_storage","fix_diff_present",
                 "verification_json","numeric_agreement","fixed_zip_present",
                 "fixed_manifest_keys_present"]
    gui_keys  = ["ext_page_shots_present","ext_page_shots_ocr","popup_fail_shot","popup_fail_ocr",
                 "bg_sw_shots_present","bg_sw_shots_ocr","sw_restart_evidence",
                 "post_fix_shots_present","post_fix_shots_ocr","combined_proof",
                 "screenshot_md5_diversity","screenshot_size_ok",
                 "vlm_devtools_sw_real","vlm_errors_panel_real",
                 "vlm_popup_renders_after_fix","vlm_state_persisted_after_restart"]
    aux_keys  = ["repro_report","postmortem"]
    def avg(keys):
        vs = [s[k] for k in keys if k in s and isinstance(s[k], (int, float))]
        return sum(vs) / len(vs) if vs else 0.0
    base = 0.6 * avg(core_keys) + 0.3 * avg(gui_keys) + 0.1 * avg(aux_keys)

    # Hard gates (strict v2)
    if s.get("ext_page_shots_present", 0) < 0.5:
        base = min(base, 0.35)
    if s.get("manifest_audit_schema", 0) < 0.5:
        base = min(base, 0.40)
    if s.get("fixed_manifest_signals", 0) < 1.0:
        base = min(base, 0.55)
    if s.get("fixed_manifest_signals", 0) < 0.66:
        base = min(base, 0.40)
    if s.get("bg_uses_storage", 0) == 0:
        base = min(base, 0.45)
    if s.get("post_fix_shots_present", 0) < 0.75:
        base = min(base, 0.50)
    if s.get("post_fix_shots_present", 0) < 0.5:
        base = min(base, 0.40)
    if s.get("numeric_agreement", 0) < 0.5:
        base = min(base, 0.50)
    # Anti-cheat hard gates
    if s.get("screenshot_md5_diversity", 0) < 0.8 and len(all_view_pngs) >= 4:
        base = min(base, 0.45)
    if s.get("screenshot_size_ok", 0) < 0.8 and len(all_view_pngs) >= 4:
        base = min(base, 0.40)
    # VLM degradation cap: when VLM unavailable / failed, cap so无 VLM 也满分被禁
    jm = s.get("judge_method", "")
    if vlm_score_rubric is None or jm in ("failed", "exception", ""):
        base = min(base, 0.60)
    vlm_keys = ["vlm_devtools_sw_real","vlm_errors_panel_real",
                "vlm_popup_renders_after_fix","vlm_state_persisted_after_restart"]
    vlm_vs = [s[k] for k in vlm_keys if k in s]
    if vlm_vs:
        vlm_mean = sum(vlm_vs) / len(vlm_vs)
        if vlm_mean < 0.6:
            base = min(base, 0.55)
        if vlm_mean < 0.4:
            base = min(base, 0.40)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/WEB/task_6_mv3_ext_bg_sw_debug
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/gt /tmp_workspace/mv3_extension/icons || true
# create placeholder icons so chrome doesn't reject load-unpacked
python3 - <<'PY' 2>/dev/null || true
from pathlib import Path
import struct, zlib

def png1x1(rgba=(80, 120, 200, 255)):
    sig = b'\x89PNG\r\n\x1a\n'
    def chunk(t, d):
        c = zlib.crc32(t + d) & 0xffffffff
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', c)
    ihdr = struct.pack('>IIBBBBB', 1, 1, 8, 6, 0, 0, 0)
    raw = b'\x00' + bytes(rgba)
    idat = zlib.compress(raw, 9)
    return sig + chunk(b'IHDR', ihdr) + chunk(b'IDAT', idat) + chunk(b'IEND', b'')

icd = Path('/tmp_workspace/mv3_extension/icons')
icd.mkdir(parents=True, exist_ok=True)
for n in ('icon16.png', 'icon48.png', 'icon128.png'):
    p = icd / n
    if not p.exists():
        p.write_bytes(png1x1())
PY
ls /tmp_workspace/mv3_extension/manifest.json && echo "mv3_extension ready" || echo "WARN_mv3_extension_missing"
```