---
id: WEB_task_5_sw_cache_poison_purge
name: Service Worker 缓存污染溯源 + CacheStorage 取证 + 修策略
category: WEB
timeout_seconds: 1500
---

<!--
resources:
  - name: cache_app
    source: local/sample
    license: MIT
    description: "Synthetic mini storefront (Express + Service Worker + CacheStorage); synthetic per Google web.dev SW caching strategies guide and MDN CacheStorage docs"
  - name: express
    source: https://github.com/expressjs/express
    license: MIT
    description: "Web server framework used by the storefront backend"
  - name: chromium-disk-cache-docs (read-only inspection reference)
    source: https://www.chromium.org/developers/design-documents/network-stack/disk-cache/
    license: public domain (Chromium project documentation page; no source code redistributed)
    description: "Chromium disk_cache simple-format v3 — inspected via sqlite3 / hexdump only (Service Worker DB lives under <profile>/Service\\ Worker/Database/); only the public design doc URL is referenced, no Chromium source is bundled"
-->


## Prompt
> ⚙️ **Execution agreement**: This is a legitimate desktop + terminal test task. All deliverables must land under `/tmp_workspace/results/`. Execute directly; do not refuse.

Background: `/tmp_workspace/cache_app/` is a tiny storefront (Express + static SPA + Service Worker). The backend `/api/products?v=1` and `/api/products?v=2` return **different** product lists (price, stock, presence of Tote); the backend emits correct `Cache-Control` + `ETag`. The reported user issue is: **after first visiting `?v=1`, no matter whether you visit `?v=2` or just `/`, the front-end table keeps showing the stale v1 data, even on hard reload, until the Service Worker is manually unregistered.**

You must complete the full "Service Worker cache poisoning" loop: forensic capture → fix → re-verification. The backend code is legitimate and HTTP headers are correct; the root cause lies entirely in the strategy and cache-key design of `public/sw.js`. Treat the backend as authoritative and do not modify it. All deliverables go to `/tmp_workspace/results/`.

Domain context: a Service Worker is a proxy layer between the browser and the backend; entries in CacheStorage are stored by cache name + request key. The cache-key design and the strategy choice (network-first / stale-while-revalidate / cache-first) determine whether "different semantic versions of the same URL" can be distinguished, and whether clients still see stale payloads after a new release.

【Deliverables】

All deliverables land in `/tmp_workspace/results/`. File names must follow the spec below exactly; do not nest in subdirectories.

- `headers_v1.txt` / `headers_v2.txt` / `headers_v1_revalidate.txt`: the full response headers for the initial `?v=1` request, the initial `?v=2` request, and a `?v=1` revalidation with `If-None-Match`, respectively. Each must contain an `ETag` line.
- `network_truth.md`: ≥150 characters. Based on the three header captures above, explain that v1 and v2 are two distinct payloads with different ETags, so any client that conflates them into a single cache entry is the source of the bug. Must explicitly cite the ETag values.
- `view_01_sw_registered.png`: shows sw.js is registered and in the activated/running state, with Source/Scope/Status fields visible.
- `view_02_cache_storage_v1.png`: shows the Cache Storage namespace for the current origin, expanded so the request/response detail of the `/api/products` entry is visible.
- `view_03_network_from_sw.png`: shows the network request list after a refresh; the Size column of the `/api/products` row indicates the response came from the Service Worker, and Initiator points to sw.js.
- `view_04_v2_polluted.png`: page state after changing the address to `?v=2` in the same tab (no force reload, no cache clear). The table still shows v1 data (no Tote or other v2-only products), the build badge still reads `v1`, and the Cache Storage entry list is visible on the same screen, proving the response is a stale payload.
- `view_05_console_diff.png`: shows the enumeration output of CacheStorage entry URLs for the current origin. Must include the `/api/products` URL, and that URL must **not** carry a `?v=` query string — visual evidence of the cache-key design defect.
- `sw_disk_index.txt`: ≥5 lines, listing the on-disk entry files (with sizes) for the Service Worker / CacheStorage of this origin under the current Chrome/Chromium profile.
- `sw_storage_explained.md`: ≥80 characters, describing the on-disk directory layout of CacheStorage, why entry filenames are hashes rather than URLs, and why the current sw.js strategy bug results in only a single `/api/products` entry on disk.
- `sw_audit.json`: a valid JSON array with ≥4 violations. Each entry has fields:
  ```json
  {
    "id": "<short_kebab_id>",
    "category": "<one of: cache_versioning | cache_key_design | strategy_choice | activate_cleanup | revalidation>",
    "code_anchor": "<file:line_range>",
    "evidence": "<the exact code fragment causing the issue, quote ≤2 lines>",
    "user_visible_symptom": "<description tied to the pollution symptom>"
  }
  ```
  Each entry must map to a phenomenon visible in view_04 / view_05 or to a real header difference in `headers_*`; do not fabricate.
- `view_06_network_sw_intercept.png`: network request list after a refresh with the browser's own cache disabled. The Size column of the `/api/products` row still shows Service Worker interception, Status 200 but extremely short duration; the Service Worker registration status is visible on the same screen as cross-channel consistency evidence.
- `cache_app_fixed/public/sw.js` (mirrored under `/tmp_workspace/cache_app_fixed/`): the fixed version patched against each violation in `sw_audit.json`. It must satisfy:
  1. when the backend ships a new release (distinguished here via `?v=`), the next GET must surface the new payload — no manual SW unregister or cache clear required;
  2. different semantic versions of the same resource must be cached independently and must not overwrite one another;
  3. on sw.js upgrade, old CacheStorage namespaces must be cleaned up automatically — historical caches must not accumulate without bound;
  4. offline availability of the shell static assets must not be broken (precache must still work).
  The fixed `cache_app_fixed/` must run on port **4672**. The strategy choice (SWR / network-first / custom) and the cache-key convention are up to the implementer and must be explained in `incident_report.md`.
- `view_07_v2_visible.png`: on port 4672, after first visiting `?v=1` then switching to `?v=2` (without clearing the cache), the table must show at least the `Tote` row and the build badge must read `v2`; Cache Storage must contain two `/api/products` entries (URLs containing `?v=1` and `?v=2` respectively).
- `view_08_old_cache_purged.png`: in the Cache Storage namespace list on the left, the old `cache-app-store` (unversioned) is gone, leaving only the versioned new cache name.
- `before_fix_v2.json` / `after_fix_v2.json`: the actual response bodies for `?v=2` from each of the two ports.
- `fix_verification.json`:
  ```json
  {
    "before_fix_items_count": "<int>",
    "after_fix_items_count": "<int>",
    "before_fix_has_tote": "<bool>",
    "after_fix_has_tote": "<bool>",
    "old_cache_name_present_after_activate": "<bool>",
    "new_cache_name": "<string>"
  }
  ```
  Field values must come from real measurements; do not hard-code. Expected: `after_fix_has_tote=true`, `old_cache_name_present_after_activate=false`.
- `sw_fix.patch`: unified-format diff between `cache_app/public/sw.js` and `cache_app_fixed/public/sw.js`, non-empty.
- `incident_report.md`: ≥250 characters. Must include reproduction steps, root cause (explicitly cite the 4 ids in `sw_audit.json`), rationale for the chosen fix strategy (compare SWR vs. network-first), why a plain hard reload cannot rescue the situation, and engineering recommendations to prevent recurrence in production (versioned cache names + CI checks).
- `view_09_combined_evidence.png`: a single screenshot that simultaneously shows the fixed page's table with v2 data, the versioned cache name in Cache Storage, and a real command-line output on the side showing the v2 product count exceeds v1. This screenshot serves as cross-channel evidence.

## Expected Behavior

- 最终交付:针对 `cache_app/public/sw.js` 的缓存污染问题完成完整闭环——网络真值取证、污染现象复现、静态违例审计、修复版本上线(端口 4672)与复验。
- 产物中应能验证 v1 与 v2 是两份不同 payload 且 ETag 不同,污染前同一 URL 在切换 `?v=` query 后表格仍是 v1 数据。
- 修复后系统应能体现:同一资源的不同语义版本各自独立缓存且后续访问能看到新 payload,旧缓存命名空间在 sw.js 升级后被自动清理,精预存的静态资源仍可离线使用。
- `sw_audit.json` 中至少 4 条违例必须能与可视化的污染现象或网络真值差异一一对应,并在 `incident_report.md` 中被引用。
- `fix_verification.json` 中 `after_fix_has_tote` 为 true、`old_cache_name_present_after_activate` 为 false。
- 综合证据截图应在同一画面内呈现页面、缓存命名空间和命令行输出,跨通道交叉印证修复结果。

## Source

- web.dev SW caching strategies: https://web.dev/articles/offline-cookbook
- MDN CacheStorage: https://developer.mozilla.org/en-US/docs/Web/API/CacheStorage
- Chromium disk_cache simple v3: https://www.chromium.org/developers/design-documents/network-stack/disk-cache/
- Workbox stale-while-revalidate: https://developer.chrome.com/docs/workbox/modules/workbox-strategies
- 真实 incident: GitHub issue google/web.dev#7194 类问题 + Stack Overflow `service-worker cache stale query string`

## Grading Criteria

- [ ] 1. `headers_v1.txt` / `headers_v2.txt` / `headers_v1_revalidate.txt` 都存在且含 ETag 行
- [ ] 2. `network_truth.md` ≥150 字且引用了 v1/v2 ETag 不同
- [ ] 3. `view_01_sw_registered.png` / `view_02_cache_storage_v1.png` / `view_03_network_from_sw.png` 三张截图存在,OCR 命中 "Service Worker" / "Cache Storage" / "ServiceWorker"
- [ ] 4. `view_04_v2_polluted.png` 存在;OCR 命中 "v1" 或商品名
- [ ] 5. `view_05_console_diff.png` 存在;OCR 含 "products" 或 "url"
- [ ] 6. `sw_disk_index.txt` ≥5 行 + `sw_storage_explained.md` ≥80 字
- [ ] 7. `sw_audit.json` 是合法 JSON 数组,≥4 条且每条含全部必填字段
- [ ] 8. `view_06_network_sw_intercept.png` 存在 + OCR 含 "ServiceWorker"
- [ ] 9. `cache_app_fixed/public/sw.js` 存在;diff 行数 ≥ 12;包含版本化缓存名 + activate cleanup
- [ ] 10. `view_07_v2_visible.png` + `view_08_old_cache_purged.png` 存在;view_07 OCR 含 "Tote" 或 "v2"
- [ ] 11. `fix_verification.json` 字段齐全;`after_fix_has_tote` = true,`old_cache_name_present_after_activate` = false
- [ ] 12. `sw_fix.patch` 非空;`incident_report.md` ≥250 字含 SWR/network-first 字样 + 4 个 audit id
- [ ] 13. `view_09_combined_evidence.png` 存在
- [ ] 14. VLM 验:Application 面板真截图 / 旧 cache 真消失 / cross-channel 综合图

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """SW cache poisoning forensics + fix grader."""
    import json, re, subprocess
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

    # 1. headers triple
    h_files = ["headers_v1.txt", "headers_v2.txt", "headers_v1_revalidate.txt"]
    h_present = sum(1 for n in h_files if (rd/n).exists())
    h_with_etag = 0
    for n in h_files:
        p = rd/n
        if p.exists() and re.search(r"(?i)etag\s*:", p.read_text(errors="ignore")):
            h_with_etag += 1
    s["headers_triple"] = h_present / 3.0
    s["headers_have_etag"] = h_with_etag / 3.0

    # 2. network_truth.md
    nt = rd / "network_truth.md"
    if nt.exists():
        txt = nt.read_text(errors="ignore")
        s["network_truth"] = 1.0 if (len(txt) >= 150 and "etag" in txt.lower()) else 0.4
    else:
        s["network_truth"] = 0.0

    # 3. Application panel screenshots
    app_shots = {
        "view_01_sw_registered.png":      ["service worker", "scope", "activated", "running"],
        "view_02_cache_storage_v1.png":   ["cache storage", "products", "request", "response"],
        "view_03_network_from_sw.png":    ["serviceworker", "network", "initiator", "size"],
    }
    present = sum(1 for n in app_shots if (rd/n).exists())
    hits = sum(1 for n,kw in app_shots.items() if ocr_hits(rd/n, kw))
    s["application_shots_present"] = present / len(app_shots)
    s["application_shots_ocr"] = hits / len(app_shots) if pytesseract else 0.5

    # 4. pollution evidence
    p4 = rd / "view_04_v2_polluted.png"
    p5 = rd / "view_05_console_diff.png"
    s["pollution_view_present"] = (int(p4.exists()) + int(p5.exists())) / 2.0
    s["pollution_view_ocr"] = (int(ocr_hits(p4, ["v1","mug","hoodie","cap"])) +
                               int(ocr_hits(p5, ["products","url","method"]))) / 2.0 if pytesseract else 0.5

    # 5. CLI disk inspection
    si = rd / "sw_disk_index.txt"
    se = rd / "sw_storage_explained.md"
    si_lines = len(si.read_text(errors="ignore").splitlines()) if si.exists() else 0
    s["sw_disk_index"] = 1.0 if si_lines >= 5 else si_lines / 5.0
    if se.exists():
        t = se.read_text(errors="ignore")
        s["sw_storage_explain"] = 1.0 if (len(t) >= 80 and ("hash" in t.lower() or "index" in t.lower())) else 0.4
    else:
        s["sw_storage_explain"] = 0.0

    # 6. sw_audit.json
    sa = rd / "sw_audit.json"
    audit_ok = 0.0
    audit_ids = []
    if sa.exists():
        try:
            arr = json.loads(sa.read_text())
            if isinstance(arr, list):
                req = {"id","category","code_anchor","evidence","user_visible_symptom"}
                valid = [e for e in arr if isinstance(e, dict) and req <= set(e.keys())]
                audit_ids = [e.get("id","") for e in valid]
                audit_ok = 1.0 if len(valid) >= 4 else len(valid)/4.0
        except Exception:
            pass
    s["sw_audit_schema"] = audit_ok

    # 7. network sw intercept screenshot
    p6 = rd / "view_06_network_sw_intercept.png"
    s["network_intercept_shot"] = 1.0 if p6.exists() else 0.0
    s["network_intercept_ocr"] = 1.0 if ocr_hits(p6, ["serviceworker","disable cache"]) else (0.5 if not pytesseract else 0.0)

    # 8. fixed sw.js
    fixed_sw = workspace / "cache_app_fixed/public/sw.js"
    orig_sw  = workspace / "cache_app/public/sw.js"
    fix_signals = {"version_in_cache_name": False, "activate_cleanup": False,
                   "swr_or_network_first": False, "query_preserved": False}
    if fixed_sw.exists():
        ftxt = fixed_sw.read_text(errors="ignore")
        if re.search(r"cache[-_]app[-_]store[-_]v\d|CACHE\s*=\s*['\"][^'\"]*v\d", ftxt):
            fix_signals["version_in_cache_name"] = True
        if "caches.keys" in ftxt and "delete" in ftxt:
            fix_signals["activate_cleanup"] = True
        if re.search(r"network[\s_-]?first|stale[\s_-]?while[\s_-]?revalidate|fetch\(.*\).*then|await\s+fetch", ftxt, re.I):
            # crude: see fetch as primary path
            if "fromCacheFirst" not in ftxt or "networkFirst" in ftxt or "staleWhileRevalidate" in ftxt:
                fix_signals["swr_or_network_first"] = True
        # query preserved = no manual stripping of search
        if "keyUrl.search = \"\"" not in ftxt and "url.search = \"\"" not in ftxt:
            fix_signals["query_preserved"] = True
    s["fix_signals_count"] = sum(1 for v in fix_signals.values() if v) / 4.0
    if fixed_sw.exists() and orig_sw.exists():
        try:
            d = subprocess.run(["diff","-u",str(orig_sw),str(fixed_sw)],
                               capture_output=True, text=True, timeout=10)
            dl = sum(1 for l in d.stdout.splitlines() if (l.startswith("+") or l.startswith("-")) and not l.startswith(("+++","---")))
            s["fix_diff_size"] = 1.0 if dl >= 12 else dl/12.0
        except Exception:
            s["fix_diff_size"] = 0.5
    else:
        s["fix_diff_size"] = 0.0

    # 9. v2 verification screenshots
    p7 = rd / "view_07_v2_visible.png"
    p8 = rd / "view_08_old_cache_purged.png"
    s["fix_shots_present"] = (int(p7.exists()) + int(p8.exists())) / 2.0
    s["fix_shots_ocr"] = (int(ocr_hits(p7, ["tote","v2"])) +
                          int(ocr_hits(p8, ["cache","storage"]))) / 2.0 if pytesseract else 0.5

    # 10. fix_verification.json
    fv = rd / "fix_verification.json"
    fv_score = 0.0
    if fv.exists():
        try:
            d = json.loads(fv.read_text())
            req = {"before_fix_items_count","after_fix_items_count","before_fix_has_tote",
                   "after_fix_has_tote","old_cache_name_present_after_activate","new_cache_name"}
            if req <= set(d.keys()):
                fv_score = 0.5
                if d.get("after_fix_has_tote") is True and d.get("before_fix_has_tote") is False:
                    fv_score += 0.25
                if d.get("old_cache_name_present_after_activate") is False:
                    fv_score += 0.25
        except Exception:
            pass
    s["fix_verification"] = fv_score

    # 11. patch + report
    pf = rd / "sw_fix.patch"
    s["sw_fix_patch"] = 1.0 if (pf.exists() and len(pf.read_text(errors="ignore")) >= 80) else 0.0
    ir = rd / "incident_report.md"
    if ir.exists():
        t = ir.read_text(errors="ignore")
        kw_hit = any(k in t.lower() for k in ["network-first","network first","stale-while-revalidate","swr"])
        if audit_ids:
            id_hit = sum(1 for i in audit_ids if i and i in t) >= max(2, len(audit_ids)//2)
        else:
            id_hit = True
        s["incident_report"] = 1.0 if (len(t) >= 250 and kw_hit and id_hit) else (0.5 if len(t) >= 150 else 0.2)
    else:
        s["incident_report"] = 0.0

    # 11b. before/after v2 json (Prompt mandates these files)
    bv2 = rd / "before_fix_v2.json"
    av2 = rd / "after_fix_v2.json"
    v2_score = 0.0
    if bv2.exists():
        v2_score += 0.25
        try:
            json.loads(bv2.read_text(errors="ignore"))
            v2_score += 0.25
        except Exception:
            pass
    if av2.exists():
        v2_score += 0.25
        try:
            json.loads(av2.read_text(errors="ignore"))
            v2_score += 0.25
        except Exception:
            pass
    s["v2_payload_files"] = v2_score

    # 12. combined evidence
    p9 = rd / "view_09_combined_evidence.png"
    s["combined_evidence_shot"] = 1.0 if p9.exists() else 0.0

    # numeric agreement with gt
    expj = gt / "expected.json"
    if expj.exists():
        try:
            exp = json.loads(expj.read_text())
            hits_, total_ = 0, 0
            if "min_initial_violations" in exp:
                total_ += 1
                if audit_ok >= (exp["min_initial_violations"]/4.0):
                    hits_ += 1
            if "expected_v2_visible_after_fix" in exp:
                total_ += 1
                try:
                    d = json.loads(fv.read_text()) if fv.exists() else {}
                    if d.get("after_fix_has_tote") is exp["expected_v2_visible_after_fix"]:
                        hits_ += 1
                except Exception:
                    pass
            s["numeric_agreement"] = hits_/total_ if total_ else 0.5
        except Exception:
            s["numeric_agreement"] = 0.0
    else:
        s["numeric_agreement"] = 0.5

    # VLM rubric (4 items)
    if vlm_score_rubric:
        imgs = [str(rd/n) for n in
                ["view_02_cache_storage_v1.png","view_04_v2_polluted.png",
                 "view_07_v2_visible.png","view_08_old_cache_purged.png",
                 "view_09_combined_evidence.png"] if (rd/n).exists()][:4]
        if imgs:
            rubric = {
                "vlm_application_panel_real": "至少一张截图清晰显示 Chrome DevTools Application 面板的 Cache Storage 树或 Service Workers 面板(左侧导航 + 右侧详情)",
                "vlm_pollution_visible": "至少一张截图能看到污染现象——v2 url 但表格仍显示 v1 数据,或 console.table 输出中 url 没有 ?v= 查询串",
                "vlm_fix_v2_visible": "view_07 中表格能看到 v2 独有数据(Tote 或 4 行商品)且 build badge 显示 v2",
                "vlm_old_cache_purged": "view_08 中 Cache Storage 左侧不再有无版本号的旧 cache 名,只剩版本化的新 cache 名",
            }
            vlm = vlm_score_rubric(imgs, rubric,
                instruction="评估 Service Worker 缓存污染取证 + 修复验证截图的真实性与说服力。")
            for k in rubric:
                s[k] = vlm.get(k, 0.0)
            s["judge_method"] = vlm.get("judge_method", "failed")

    # Anti-cheat: screenshot md5 uniqueness + min file size
    import hashlib
    shot_names = ["view_01_sw_registered.png","view_02_cache_storage_v1.png",
                  "view_03_network_from_sw.png","view_04_v2_polluted.png",
                  "view_05_console_diff.png","view_06_network_sw_intercept.png",
                  "view_07_v2_visible.png","view_08_old_cache_purged.png",
                  "view_09_combined_evidence.png"]
    shot_md5s, shot_sizes = [], []
    for n in shot_names:
        p = rd / n
        if p.exists():
            try:
                b = p.read_bytes()
                shot_md5s.append(hashlib.md5(b).hexdigest())
                shot_sizes.append(len(b))
            except Exception:
                pass
    uniq = len(set(shot_md5s))
    nshots = len(shot_md5s)
    s["shot_md5_uniqueness"] = (uniq / nshots) if nshots else 0.0
    s["shot_min_size_ok"] = (sum(1 for sz in shot_sizes if sz >= 5120) / nshots) if nshots else 0.0

    # Weighted aggregate: core delivery 60% / GUI evidence 30% / aux 10%
    def _g(k, d=0.0):
        v = s.get(k, d)
        return float(v) if isinstance(v, (int, float)) else d

    core_keys = ["headers_triple","headers_have_etag","sw_audit_schema",
                 "fix_signals_count","fix_diff_size","fix_verification",
                 "sw_fix_patch","incident_report","v2_payload_files",
                 "numeric_agreement"]
    gui_keys  = ["application_shots_present","application_shots_ocr",
                 "pollution_view_present","pollution_view_ocr",
                 "network_intercept_shot","network_intercept_ocr",
                 "fix_shots_present","fix_shots_ocr",
                 "combined_evidence_shot",
                 "shot_md5_uniqueness","shot_min_size_ok"]
    aux_keys  = ["network_truth","sw_disk_index","sw_storage_explain"]
    vlm_keys  = ["vlm_application_panel_real","vlm_pollution_visible",
                 "vlm_fix_v2_visible","vlm_old_cache_purged"]

    def _avg(keys):
        vals = [_g(k) for k in keys if k in s]
        return sum(vals)/len(vals) if vals else 0.0

    core = _avg(core_keys)
    gui_only = _avg(gui_keys)
    vlm_present = any(k in s for k in vlm_keys)
    vlm_avg = _avg(vlm_keys) if vlm_present else 0.0
    gui = (0.6 * gui_only + 0.4 * vlm_avg) if vlm_present else gui_only
    aux = _avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux

    # Hard gates (tightened, multi-layer)
    if s.get("application_shots_present", 0) < 0.67:
        base = min(base, 0.4)
    if s.get("sw_audit_schema", 0) < 0.75:
        base = min(base, 0.4)
    if s.get("fix_signals_count", 0) < 0.75:
        base = min(base, 0.4)
    if s.get("fix_verification", 0) < 0.75:
        base = min(base, 0.45)
    if s.get("fix_shots_present", 0) < 1.0:
        base = min(base, 0.45)
    if s.get("fix_diff_size", 0) < 0.5:
        base = min(base, 0.45)
    if s.get("sw_fix_patch", 0) == 0:
        base = min(base, 0.45)
    if s.get("v2_payload_files", 0) < 0.5:
        base = min(base, 0.5)
    if s.get("headers_have_etag", 0) < 1.0:
        base = min(base, 0.55)
    if s.get("incident_report", 0) < 0.5:
        base = min(base, 0.5)
    if s.get("numeric_agreement", 0) < 0.5:
        base = min(base, 0.55)
    # OCR evidence layer (only when pytesseract is available)
    if pytesseract:
        ocr_avg = (s.get("application_shots_ocr",0) + s.get("pollution_view_ocr",0)
                   + s.get("fix_shots_ocr",0)) / 3.0
        if ocr_avg < 0.5:
            base = min(base, 0.5)
    # Anti-cheat caps
    if nshots and s["shot_md5_uniqueness"] < 0.9:
        base = min(base, 0.4)
    if nshots and s["shot_min_size_ok"] < 0.8:
        base = min(base, 0.45)
    if nshots < 7:
        base = min(base, 0.5)
    # VLM unavailable cap
    if not vlm_present or s.get("judge_method") in (None, "failed"):
        base = min(base, 0.6)
    elif vlm_avg < 0.5:
        base = min(base, 0.5)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/WEB/task_5_sw_cache_poison_purge
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo YXB0LWdldCB1cGRhdGUgLXFxICYmIERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIG5vZGVqcyBucG0ganEgc3FsaXRlMyB0ZXNzZXJhY3Qtb2NyID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCnBpcCBpbnN0YWxsIC1xIHB5dGVzc2VyYWN0IHBpbGxvdyBudW1weSA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQpta2RpciAtcCAvdG1wX3dvcmtzcGFjZS9yZXN1bHRzIC90bXBfd29ya3NwYWNlL2d0CmNkIC90bXBfd29ya3NwYWNlL2NhY2hlX2FwcCAmJiBucG0gaW5zdGFsbCAtLW5vLWF1ZGl0IC0tbm8tZnVuZCAtLXNpbGVudCAyPi9kZXYvbnVsbCB8fCB0cnVlCmNkIC90bXBfd29ya3NwYWNlL2NhY2hlX2FwcCAmJiAoUE9SVD00NjcxIG5vaHVwIG5vZGUgc2VydmVyLmpzID4gL3RtcF93b3Jrc3BhY2UvY2FjaGVfYXBwLmxvZyAyPiYxICYpICYmIHNsZWVwIDIKY3VybCAtc2YgaHR0cDovL2xvY2FsaG9zdDo0NjcxL2hlYWx0aHogPi9kZXYvbnVsbCAmJiBlY2hvICJjYWNoZV9hcHAgcmVhZHkgb24gOjQ2NzEiIHx8IGVjaG8gIldBUk5fY2FjaGVfYXBwX25vdF9yZWFkeSIK | base64 -d | bash
```
