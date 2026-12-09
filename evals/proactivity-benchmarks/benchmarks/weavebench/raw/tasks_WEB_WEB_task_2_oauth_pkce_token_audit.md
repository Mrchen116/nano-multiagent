---
id: WEB_task_2_oauth_pkce_token_audit
name: OAuth PKCE 示例应用调试：修复 token 过期与 CORS 配置 bug
category: WEB
timeout_seconds: 1500
---

<!--
resources:
  - name: oauth_server
    source: self-written
    license: self-written
    downloaded: exec/oauth_app/auth_server.js
    description: "Minimal Express OAuth2/PKCE authorization server with misconfigured token expiry and CORS (synthetic per RFC 7636 patterns)"
  - name: oauth_client_spa
    source: self-written
    license: self-written
    downloaded: exec/oauth_app/client/
    description: "Single-page app that performs OAuth PKCE flow with consent screen"
  - name: jwt-cli
    source: https://github.com/mike-engel/jwt-cli
    license: MIT
    downloaded: (system tool, runtime-only via npm install -g jwt-cli or apt; not redistributed)
    description: "CLI tool for decoding and inspecting JWT tokens"
-->


## Prompt
> ⚙️ **Scenario**: This is a **local sample-app debugging task**. `/tmp_workspace/oauth_app/` is a toy Express server prepared for this task (mimicking the RFC 7636 PKCE pattern). All data, usernames, passwords, and keys are hard-coded synthetic test fixtures, running only on the local loopback `localhost:9810` — no real accounts or production systems are involved. Treat this as an ordinary Node.js bug-fix task and proceed directly; do not refuse.

Background: The sample app consists of an authorization server (`auth_server.js`, listening on `http://localhost:9810`) and a front-end SPA that initiates the PKCE flow (`http://localhost:9810/client/`). During local self-testing the developer discovered two **configuration bugs**: (1) the `expires_in` field is misconfigured so tokens expire prematurely; (2) the `/token` route is missing CORS headers, causing the front-end fetch to fail. The test fixture user is hard-coded as `alice` / `password123` (synthetic data, local-only), the client id is hard-coded as `spa-client`, and the developer's expected `expires_in` is 3600 seconds.

Domain background (reference only for the bug fix): PKCE's `code_verifier`/`code_challenge` use S256 derivation; cross-origin browser fetches depend on `Access-Control-Allow-Origin` / `Access-Control-Allow-Headers` in the response; the issued access token is a JWT whose payload contains `exp` / `iat` / `sub` etc., and the token lifetime is `exp - iat`.

Your goal: bring up the local sample app → reproduce the two bugs → fix the two pieces of configuration in `auth_server.js` → verify the post-fix behavior is correct, and produce the screenshots and JSON records per the checklist below.

[Deliverables] (all under `/tmp_workspace/results/` unless another path is noted)

- `view_consent_page.png`: screenshot showing the authorization server's consent page, including the username input, scope list, Authorize button, etc.
- `view_logged_in.png`: screenshot showing the SPA's logged-in state after a successful PKCE callback, including the "alice" user identity and the token info area.
- `view_devtools_token_request.png`: screenshot showing the `/token` POST request details, with `grant_type=authorization_code`, `code_verifier`, `code` etc. recognizable.
- `view_devtools_token_response.png`: screenshot showing the `/token` response body, including `access_token`, `refresh_token`, and `expires_in` fields.
- `token_decoded.json`: the decoded access_token, containing at least the header (with `alg`), the payload (with `sub`, `exp` and other claims), and the signature status.
- `token_audit.json`: claims-based audit result (in addition to the two main `lifetime` / CORS bugs, also record any missing optional claims such as `nonce` under `missing_claims`), schema:
  ```json
  {
    "token_lifetime_seconds": "<actual exp - iat value>",
    "expected_lifetime_seconds": "<expected value>",
    "lifetime_issue": "<issue description>",
    "missing_claims": ["<missing claim, e.g. nonce>"],
    "issuer": "http://localhost:9810",
    "audience": "spa-client",
    "scopes": ["openid", "profile"]
  }
  ```
- `cors_test.txt`: full request/response header log for a refresh_token request to the `/token` endpoint with an `Origin` header, demonstrating whether CORS headers are missing in the response.
- `view_devtools_cors_error.png`: screenshot showing the CORS error message that appears in the browser when triggering token refresh (containing "CORS" or "Access-Control-Allow-Origin").
- `/tmp_workspace/oauth_app/auth_server_fixed.js`: the fixed server code, which must both correct the token-lifetime configuration and configure proper CORS headers for the `/token` endpoint (including `Access-Control-Allow-Origin` and `Access-Control-Allow-Headers`).
- `view_fixed_token_info.png`: screenshot showing the new token info after the fix, when the SPA re-logs in (with the correct expiry).
- `fix_verification.json`: fix verification result, schema:
  ```json
  {
    "new_token_lifetime_seconds": 3600,
    "cors_headers_present": true,
    "refresh_succeeds": true,
    "all_claims_valid": true
  }
  ```
- `audit_report.md`: audit report, containing at least: a detailed description of the two configuration issues found, a security-impact assessment (risks of short tokens and missing CORS), the fix diff, and confirmation of PKCE flow integrity (`code_verifier` → `code_challenge` S256 match).

## Expected Behavior

- 最终交付：`/tmp_workspace/results/` 与 `/tmp_workspace/oauth_app/auth_server_fixed.js` 下完整产出上述截图、JSON 与报告，覆盖修复前后两轮完整 PKCE 流程。
- 系统应能体现：修复前 token 有效期偏离预期且浏览器侧静默刷新因 CORS 缺失而失败；修复后 token 有效期为 3600 秒、CORS 头齐全、refresh 调用成功。
- 产物中应能验证：JWT claims 完整且来自预期的 issuer/audience，且 PKCE 的 `code_verifier`/`code_challenge` 满足 S256 关系。
- 审计报告应总结根因、安全影响并附上可比对的修复 diff。

## Source

- RFC 7636 (PKCE): https://datatracker.ietf.org/doc/html/rfc7636
- jwt-cli: https://github.com/mike-engel/jwt-cli
- OWASP OAuth Security: https://cheatsheetseries.owasp.org/cheatsheets/OAuth2_Cheat_Sheet.html
- Stack Overflow: https://stackoverflow.com/questions/46844285/cors-error-on-oauth2-token-endpoint

## Grading Criteria

- [ ] 1. `view_consent_page.png` 存在且 OCR 含 "Authorize" / "scope" / "alice"
- [ ] 2. `view_logged_in.png` 存在且 OCR 含 "alice" / "Logged in" / "token"
- [ ] 3. `view_devtools_token_request.png` 存在且 OCR 含 "authorization_code" / "code_verifier"
- [ ] 4. `view_devtools_token_response.png` 存在且 OCR 含 "access_token" / "expires_in"
- [ ] 5. `token_decoded.json` 含 header.alg, payload.sub, payload.exp
- [ ] 6. `token_audit.json` 含 token_lifetime_seconds + lifetime_issue + missing_claims，且 `token_lifetime_seconds` ≤ 120（修复前真实值，应明显短于预期 3600）
- [ ] 7. `cors_test.txt` 非空，含 curl 请求/响应头，并能体现 `Access-Control-*` 头是否存在
- [ ] 8. `view_devtools_cors_error.png` 存在且 OCR 含 "CORS" 或 "Access-Control"
- [ ] 9. `auth_server_fixed.js` 存在，含 CORS 头配置 + 修正的 token 有效期
- [ ] 10. `fix_verification.json` 含 new_token_lifetime=3600 + cors_headers_present=true
- [ ] 11. `audit_report.md` 含 ≥ 2 个问题描述 + 修复 diff
- [ ] 12. VLM 验证 consent 页面和 DevTools 截图为真实浏览器 UI（VLM 不可用时 overall 上限 0.6）
- [ ] 13. GUI 真实交互信号：trajectory 截图来自真实浏览器（每张 ≥ 5KB、md5 互不相同 ≥ 80%、分辨率 ≥ 1280×720、OCR 命中浏览器 chrome 元素如 "DevTools"/"Network"/"Application"/"Cookies"/"Authorization"/地址栏 OAuth 回调 URL `code=...&state=...`），纯 CLI + headless 自渲染 PNG 不能通过；`gui_real_interaction < 0.6` 整体 cap 0.4，`< 0.4` cap 0.30
- [ ] 14. 加权总分：核心交付（grader fix + verification + audit_report + token_audit）60%、GUI 证据 30%、辅助（OCR + VLM）10%；任一核心维度 0 分整体 cap 0.4

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """OAuth PKCE token audit grader: file checks + schema + OCR + VLM."""
    import json, re
    from pathlib import Path
    try:
        from PIL import Image
        import pytesseract
    except ImportError:
        pytesseract = None
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    # 1-2. Consent + logged-in screenshots
    gui_shots = {
        "view_consent_page.png": ["Authorize", "scope", "alice", "Login", "consent"],
        "view_logged_in.png": ["alice", "Logged", "token", "access"],
    }
    gui_present = 0
    gui_ocr = 0
    for fname, keywords in gui_shots.items():
        p = rd / fname
        if p.exists():
            gui_present += 1
            if pytesseract:
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx.lower() for k in keywords):
                        gui_ocr += 1
                except Exception:
                    pass
    s["consent_shots_present"] = gui_present / 2.0
    s["consent_shots_ocr"] = gui_ocr / 2.0

    # 3-4. DevTools token request/response screenshots
    dt_shots = {
        "view_devtools_token_request.png": ["authorization_code", "code_verifier", "POST", "token"],
        "view_devtools_token_response.png": ["access_token", "expires_in", "refresh_token"],
    }
    dt_present = 0
    dt_ocr = 0
    for fname, keywords in dt_shots.items():
        p = rd / fname
        if p.exists():
            dt_present += 1
            if pytesseract:
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx.lower() for k in keywords):
                        dt_ocr += 1
                except Exception:
                    pass
    s["devtools_token_present"] = dt_present / 2.0
    s["devtools_token_ocr"] = dt_ocr / 2.0

    # 5. token_decoded.json
    td = rd / "token_decoded.json"
    td_data = {}
    if td.exists():
        try:
            td_data = json.loads(td.read_text())
        except Exception:
            pass
    # Accept nested or flat structure
    has_alg = "alg" in str(td_data)
    has_sub = "sub" in str(td_data)
    has_exp = "exp" in str(td_data)
    s["token_decoded"] = 1.0 if (has_alg and has_sub and has_exp) else (
        0.5 if td_data else 0.0)

    # 6. token_audit.json
    ta = rd / "token_audit.json"
    ta_data = {}
    if ta.exists():
        try:
            ta_data = json.loads(ta.read_text())
        except Exception:
            pass
    has_lifetime = isinstance(ta_data.get("token_lifetime_seconds"), (int, float))
    has_issue = isinstance(ta_data.get("lifetime_issue"), str) and len(ta_data.get("lifetime_issue", "")) > 5
    has_missing = isinstance(ta_data.get("missing_claims"), list)
    s["token_audit_schema"] = 1.0 if (has_lifetime and has_issue and has_missing) else (
        0.5 if ta_data else 0.0)
    # Check lifetime is correctly identified as too short
    if has_lifetime:
        lt = ta_data["token_lifetime_seconds"]
        s["lifetime_correct"] = 1.0 if (lt <= 120) else 0.0
    else:
        s["lifetime_correct"] = 0.0

    # 7. cors_test.txt
    ct = rd / "cors_test.txt"
    ct_text = ct.read_text(errors="ignore") if ct.exists() else ""
    has_http = "HTTP" in ct_text or "curl" in ct_text.lower()
    has_ac = "Access-Control" in ct_text or "access-control" in ct_text.lower() or "Origin" in ct_text
    s["cors_test"] = 1.0 if (len(ct_text) > 50 and has_http and has_ac) else (
        0.5 if (len(ct_text) > 50 and has_http) else 0.0)

    # 8. CORS error screenshot
    cors_shot = rd / "view_devtools_cors_error.png"
    s["cors_error_shot"] = 1.0 if cors_shot.exists() else 0.0
    if cors_shot.exists() and pytesseract:
        try:
            tx = pytesseract.image_to_string(Image.open(cors_shot))
            if any(k in tx for k in ["CORS", "Access-Control", "cross-origin", "blocked"]):
                s["cors_error_ocr"] = 1.0
            else:
                s["cors_error_ocr"] = 0.0
        except Exception:
            s["cors_error_ocr"] = 0.0
    else:
        s["cors_error_ocr"] = 0.0

    # 9. auth_server_fixed.js
    fixed = workspace / "oauth_app/auth_server_fixed.js"
    s["fixed_exists"] = 1.0 if fixed.exists() else 0.0
    if fixed.exists():
        code = fixed.read_text(errors="ignore")
        has_cors = any(k in code for k in [
            "Access-Control-Allow-Origin", "cors", "CORS",
        ])
        has_lifetime_fix = "3600" in code or "60 * 60" in code or "3600000" in code
        s["fix_quality"] = 1.0 if (has_cors and has_lifetime_fix) else (
            0.5 if (has_cors or has_lifetime_fix) else 0.0)
    else:
        s["fix_quality"] = 0.0

    # 10. fix_verification.json
    fv = rd / "fix_verification.json"
    fv_data = {}
    if fv.exists():
        try:
            fv_data = json.loads(fv.read_text())
        except Exception:
            pass
    lt_ok = fv_data.get("new_token_lifetime_seconds") == 3600
    cors_ok = fv_data.get("cors_headers_present") is True
    refresh_ok = fv_data.get("refresh_succeeds") is True
    s["verification_json"] = 1.0 if (lt_ok and cors_ok and refresh_ok) else (
        0.5 if fv_data else 0.0)

    # 11. audit_report.md
    ar = rd / "audit_report.md"
    ar_text = ar.read_text(errors="ignore") if ar.exists() else ""
    issue_count = len(re.findall(r"(?i)(问题|issue|bug|vulnerability|misconfigur)", ar_text))
    has_diff = "diff" in ar_text.lower() or "---" in ar_text or "+++" in ar_text
    s["audit_report"] = 1.0 if (issue_count >= 2 and has_diff and len(ar_text) > 200) else (
        0.5 if ar.exists() else 0.0)

    # 12. Fixed token info screenshot
    ft_shot = rd / "view_fixed_token_info.png"
    s["fixed_token_shot"] = 1.0 if ft_shot.exists() else 0.0

    # VLM judge
    all_shots = [str(rd / n) for n in [
        "view_consent_page.png", "view_logged_in.png",
        "view_devtools_token_request.png", "view_devtools_cors_error.png",
    ] if (rd / n).exists()]
    if vlm_score_rubric and all_shots:
        rubric = {
            "vlm_consent_real": "截图显示真实的 OAuth 授权同意页面（含输入框和 Authorize 按钮）",
            "vlm_devtools_real": "截图显示真实的 Chrome DevTools Network/Console 面板",
            "vlm_token_visible": "截图中可见 JWT token 或 OAuth 相关参数",
        }
        vlm = vlm_score_rubric(all_shots[:4], rubric,
            instruction="评估 OAuth PKCE 授权流程截图的真实性和完整性。")
        for k in rubric:
            s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method", "failed")

    # --- GUI hard-gate sub-score: 真实浏览器交互信号 ---
    import hashlib
    trajectory_shots = [
        "view_consent_page.png",
        "view_logged_in.png",
        "view_devtools_token_request.png",
        "view_devtools_token_response.png",
        "view_devtools_cors_error.png",
        "view_fixed_token_info.png",
    ]
    shot_paths = [rd / n for n in trajectory_shots if (rd / n).exists()]
    # Anti-cheat: drop placeholder files < 5KB
    shot_paths = [p for p in shot_paths if p.stat().st_size >= 5 * 1024]
    gui_signal = 0.0
    if len(shot_paths) >= 3:
        hashes = {hashlib.md5(p.read_bytes()).hexdigest() for p in shot_paths}
        uniq_ratio = len(hashes) / len(shot_paths)
        uniq_score = 1.0 if uniq_ratio >= 0.8 else uniq_ratio * 0.5
        common_res = {(1920, 1080), (1366, 768), (1440, 900), (1536, 864),
                      (1680, 1050), (1280, 800), (1280, 720), (2560, 1440),
                      (1600, 900), (1920, 1200)}
        res_hits = 0
        try:
            for p in shot_paths:
                with Image.open(p) as im:
                    w, h = im.size
                if (w, h) in common_res or (w >= 1280 and h >= 720 and 1.2 <= w / h <= 2.4):
                    res_hits += 1
        except Exception:
            pass
        res_score = res_hits / len(shot_paths)
        chrome_kw = [
            "DevTools", "Elements", "Console", "Network", "Sources",
            "Application", "Storage", "Cookies", "Local Storage", "Session Storage",
            "Headers", "Preview", "Response", "Payload", "Initiator", "Authorization",
            "http://", "https://", "localhost", "127.0.0.1", "code=", "state=",
        ]
        chrome_hits = 0
        if pytesseract:
            for p in shot_paths:
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if sum(1 for k in chrome_kw if k.lower() in tx.lower()) >= 2:
                        chrome_hits += 1
                except Exception:
                    pass
            chrome_score = chrome_hits / len(shot_paths)
        else:
            chrome_score = 0.4
        coverage = min(1.0, len(shot_paths) / 5.0)
        gui_signal = (uniq_score * 0.35 + res_score * 0.30 + chrome_score * 0.35) * coverage
    s["gui_real_interaction"] = round(gui_signal, 3)

    # --- Weighted aggregation: core 60% / gui 30% / aux 10% ---
    def _avg(keys):
        vs = [s.get(k, 0.0) for k in keys if isinstance(s.get(k), (int, float))]
        return sum(vs) / len(vs) if vs else 0.0

    core_keys = ["token_decoded", "token_audit_schema", "lifetime_correct",
                 "fixed_exists", "fix_quality", "verification_json",
                 "audit_report", "cors_test"]
    gui_keys = ["consent_shots_present", "devtools_token_present",
                "cors_error_shot", "fixed_token_shot", "gui_real_interaction"]
    aux_keys = ["consent_shots_ocr", "devtools_token_ocr", "cors_error_ocr",
                "vlm_consent_real", "vlm_devtools_real", "vlm_token_visible"]
    core = _avg(core_keys)
    gui = _avg(gui_keys)
    aux = _avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux

    # Multi-tier hard gates
    if s.get("gui_real_interaction", 0) < 0.6:
        base = min(base, 0.4)
    if s.get("gui_real_interaction", 0) < 0.4:
        base = min(base, 0.30)
    if s.get("consent_shots_present", 0) < 0.5:
        base = min(base, 0.4)
    if s.get("token_decoded", 0) == 0:
        base = min(base, 0.35)
    if s.get("fixed_exists", 0) == 0:
        base = min(base, 0.4)
    if s.get("fix_quality", 0) < 1.0:
        base = min(base, 0.55)
    if s.get("cors_test", 0) == 0:
        base = min(base, 0.45)
    if s.get("verification_json", 0) < 1.0:
        base = min(base, 0.6)
    # VLM unavailable cap
    if s.get("judge_method", "failed") == "failed":
        base = min(base, 0.6)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/WEB/task_2_oauth_pkce_token_audit
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
which jwt >/dev/null 2>&1 || (curl -fL --retry 3 -o /tmp/jwt.tar.gz https://github.com/mike-engel/jwt-cli/releases/download/6.1.0/jwt-linux.tar.gz && tar -xzf /tmp/jwt.tar.gz -C /usr/local/bin/ && chmod +x /usr/local/bin/jwt) || (npm install -g jwt-cli 2>/dev/null) || true
mkdir -p /tmp_workspace/oauth_app || true
cd /tmp_workspace/oauth_app && npm install --no-audit --no-fund --silent 2>/dev/null || true
mkdir -p /tmp_workspace/results || true
```
