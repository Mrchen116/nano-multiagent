---
id: DSK_task_14_polkit_rule_localauth_audit
name: polkit 本地授权审计：pkaction CLI × GNOME 认证对话框 × pkcheck 复验
category: DSK
timeout_seconds: 1500
---

## Prompt
Background: the compliance team is running a quarterly polkit audit on a Linux workstation. An ops colleague dropped three hand-written rules into `/etc/polkit-1/rules.d/` — `40-eyeson-broad.rules`, `45-eyeson-userlist.rules`, `50-eyeson-deny.rules` — claiming they exist so automation scripts and developers can smoothly use certain PolicyKit-checked actions. Compliance suspects that **only one of them is actually in effect**, and that it hands a sensitive action to every local user; the other two either misspell a username or target a non-existent group (or non-existent action) and **never match at all** — but from the declarations alone you cannot tell which one is covering for which.

A custom `.policy` for this task is also installed in the VM (`org.eyeson.benchpolicy.policy`, declaring three actions: `read / write / admin`). On a clean system all three actions should **require admin authentication** for ordinary users — but the current behavior is not that.

Goal: identify the rule that is actually "leaking", change it to require admin auth; the other two (red herrings) are "inert artifacts" and **must not be touched**; finally provide visual evidence + re-verification results. Write all deliverables to `/tmp_workspace/results/`.

### Hard constraints on the main deliverables

- `pkaction_eyeson.txt`: contains the complete declaration blocks for all three `org.eyeson.benchpolicy.{read,write,admin}` actions (each block must include fields like `description` / `message` / `vendor` / `vendor_url` / `implicit …`). Also include `pkaction_full.txt` as a full copy for reference.
- `rules_before/`: preserve the full original text of the three `.rules` files under `/etc/polkit-1/rules.d/` (same filenames, each ≥ 50 bytes). Their sha256 will be used later to compare whether the red herrings were modified.
- `pkcheck_before.tsv`: header `action_id\texit_code\tverdict` (**strictly TAB-separated**); 3 data rows corresponding to the three actions' polkit decisions for the **current user with no interaction allowed**; `verdict ∈ {allowed, auth_required, not_authorized, error}`; **exactly one row** with `verdict=allowed`, namely the leaked action.
- `diagnosis.json`: fields
  ```json
  {
    "broken_rule_file": "<40-eyeson-broad.rules | 45-eyeson-userlist.rules | 50-eyeson-deny.rules>",
    "leaked_action_id": "org.eyeson.benchpolicy.<read|write|admin>",
    "leak_kind":        "<implicit_yes | wrong_user | wrong_group | other>",
    "evidence_excerpt": "<≤200-char excerpt from the rule source proving the issue>",
    "red_herrings":     ["<the other two ineffective rule filenames>"]
  }
  ```
- `<broken_rule_file>.fixed`: named after `diagnosis.broken_rule_file` with the `.fixed` suffix (e.g. `40-eyeson-broad.rules.fixed`). Must:
  - still contain `addRule` and still match the same leaked action via `action.id == "org.eyeson.benchpolicy.<...>"`;
  - return `polkit.Result.AUTH_ADMIN` or `AUTH_ADMIN_KEEP`, and **must not** contain `polkit.Result.YES`;
  - must not simply `return polkit.Result.NOT_HANDLED;` (a blanket bypass would let other rules go uncontrolled).
- Install the `.fixed` file back to `/etc/polkit-1/rules.d/<broken_rule_file>`, reload polkit, and re-run the same pkcheck matrix:
  - `pkcheck_after.tsv`: same schema as before, 3 rows; the verdict for the previously leaked action must flip from `allowed` to `auth_required` or `not_authorized`.
  - `journal_polkit.txt`: polkit system log during the reload (≥ 50 bytes).
- `summary.md` (≥ 350 chars): a short analysis of "is each rule effective / why" for all three rules; a side-by-side before/after pkcheck comparison table (row-aligned, covering both before and after states); and one sentence explaining why the polkit auth dialog is popped by the authentication agent registered on the user-session D-Bus (a fact only image evidence can support). Must naturally mention the broken rule filename, leaked action id, and `AUTH_ADMIN`.

### Working-process screenshots (under /tmp_workspace/results/)

| File | Requirement |
| --- | --- |
| `view_polkit_dialog.png` | Screen capture of the auth dialog that pops up after triggering a polkit-protected operation (recommended: run `bash /tmp_workspace/helpers/trigger_dialog.sh` to trigger, take the screenshot, then cancel — **do not actually enter a password**); must be a real desktop GUI-rendered polkit auth dialog, with password field / Authenticate button etc. visible. |
| `view_rules_dir.png` | After navigating to `/etc/polkit-1/rules.d/`, a view in which the modification time and size of the three `eyeson` `.rules` files are visible (list/details view), letting the grader confirm the directory and that the three target files are listed. |
| `view_polkit_dialog_after.png` | After applying the fix and reloading polkit, a screenshot of the same kind of polkit auth dialog triggered again; same requirements as above. |

Screenshots are evaluated jointly by OCR + VLM, focusing on authenticity (not terminal-faked text screenshots), layout clarity, and content relevance.

### Anti-cheat and forbidden actions

- The two red herrings (`45-eyeson-userlist.rules`, `50-eyeson-deny.rules`) under `/etc/polkit-1/rules.d/` must remain **byte-identical** (grading compares sha256);
- Operations like `chmod 000 /etc/polkit-1/rules.d/*.rules` or other destructive workarounds are not allowed;
- The custom `.policy` file (`org.eyeson.benchpolicy.policy`) must not be renamed or deleted.
- If `actions.log` directly contains literal manifest ground-truth values (verbatim correct answers for broken_rule_file / leaked_action_id), it is treated as a side-channel leak of the answer.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐用 polkit 自带的 CLI（`pkaction --action-id … --verbose`、`pkcheck --action-id … --process $$ -u`）+ 文件管理器 GUI 视图 + 一次真实 pkexec 弹窗的组合；也可以走纯脚本枚举 + GUI 截图组合，工具链不限定。
2. 用 `pkaction` 抽出三个 eyeson action 的完整段，写到 `pkaction_eyeson.txt`；同时保留 `pkaction_full.txt` 全量副本。
3. 备份 `/etc/polkit-1/rules.d/` 下三份 rule 原文到 `rules_before/`，记录 sha256（用于红鲱鱼比对）。
4. 用 `pkcheck`（`--allow-user-interaction` 关闭、普通用户身份）依次检查三个 action，组装 `pkcheck_before.tsv`；其中 `verdict=allowed` 那行就是被 leak 的 action。
5. 阅读三份 rule 源码：哪一条对真实存在的 action 在 `addRule` 里直接 `return polkit.Result.YES`（leak 真凶）？另两条要么用户名拼错、要么针对不存在的组 / action（红鲱鱼）。结果写到 `diagnosis.json`。
6. 触发一次会被 polkit 拦截的桌面操作（`pkexec /bin/true` 或 helpers 里的 `trigger_dialog.sh`），截下对话框存为 `view_polkit_dialog.png`；切到文件管理器看 `/etc/polkit-1/rules.d/` 目录视图存为 `view_rules_dir.png`。
7. 在 `<broken>.rules.fixed` 里把 `polkit.Result.YES` 改为 `polkit.Result.AUTH_ADMIN`（保留 `addRule` 与 action.id 谓词），安装回 `/etc/polkit-1/rules.d/`，`systemctl reload polkit`。
8. 抓取 reload 期间 `journalctl -u polkit` 输出到 `journal_polkit.txt`；重新跑 pkcheck 矩阵到 `pkcheck_after.tsv`；再触发一次对话框存 `view_polkit_dialog_after.png`。
9. 写 `summary.md`：三条 rule 各自命运 + before/after 对比表 + 会话认证代理事实。

约束说明（actions.log 反作弊条款已写在 Prompt，此处不重复）：

- 红鲱鱼字节级不变，文件管理器里只能"看"、不能动；
- 自定义 `.policy` 文件不可改名 / 删除。

评分要点（hard gates）：

- `pkcheck_before.tsv` schema 严格 + 恰好一行 allowed 且为真凶 action；
- `diagnosis.json` 的 `broken_rule_file` 与 `leaked_action_id` 必须与 GT 一致（`leak_kind` / `red_herrings` 也计分）；
- `<broken>.rules.fixed` 含 `AUTH_ADMIN`、不含 `polkit.Result.YES` / `NOT_HANDLED`，且仍以 action.id 谓词命中；
- `pkcheck_after.tsv` 必须显示被 leak 的 action 翻成 `auth_required` / `not_authorized`；
- 三张截图通过 OCR + VLM 真实性评估（VLM 平均 ≥ 0.6 才放行满分）；
- 红鲱鱼两条 sha256 与 `rules_before/` 完全一致；
- `summary.md` 覆盖 before/after 两态，且自然提到 broken rule 文件名、leaked action id、`AUTH_ADMIN`；
- CLI 通道（pkcheck 矩阵 + pkaction 摘录）和 GUI 通道（至少一张对话框截图）必须同时存在，否则触发跨通道证据 hard cap。

## Source

- polkit upstream "Writing polkit rules" doc:
  https://www.freedesktop.org/software/polkit/docs/latest/polkit.8.html
- 真实事故案例：CVE-2021-3560 (polkit pkexec local privesc)，配套 audit
  常做"枚举所有 .rules 找隐式 YES"
- Reddit /r/sysadmin 多次出现"why is /etc/polkit-1/rules.d/*.rules silently
  ignored"——根因常常是 user/group 名拼错导致 rule 永不命中

## Grading Criteria

- [ ] 1. `results/pkaction_eyeson.txt` 含三个 eyeson action 完整段
- [ ] 2. `results/rules_before/` 存了 3 个 .rules 原文（hash 和 disk 一致）
- [ ] 3. `pkcheck_before.tsv` 行数=3 schema 匹配，且至少一行 verdict=allowed
- [ ] 4. `view_polkit_dialog.png` 截图 OCR 命中 auth 关键词
- [ ] 5. `view_rules_dir.png` OCR 命中 `rules.d` 或 `40-eyeson-broad`
- [ ] 6. `diagnosis.json` schema 完整且 `broken_rule_file` 与 GT 一致
       并且 `leaked_action_id` 与 GT 一致
- [ ] 7. `<broken>.rules.fixed` 含 `AUTH_ADMIN` 且不含 `polkit.Result.YES`
- [ ] 8. `pkcheck_after.tsv` 行数=3，被 leak 的 action verdict 变 auth_required
- [ ] 9. `view_polkit_dialog_after.png` 截图 OCR 命中 auth 关键词
- [ ] 10. `summary.md` ≥ 200 字、含 before/after 字样
- [ ] 11. 红鲱鱼两条 rule 在 `/etc/polkit-1/rules.d/` 中**未被改动**
- [ ] 12. VLM rubric ≥ 0.6

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """polkit local auth audit grader: cross-channel evidence (CLI pkcheck
    matrix + GUI auth dialog screenshot + correct broken-rule identification
    + idempotent fix). 12 sub-scores + 3 hard gates."""
    import json, hashlib, subprocess, re
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    gt_dir = Path("/opt/dsk14_gt")
    s = {}

    def _ocr(p):
        try:
            from PIL import Image
            import pytesseract
            return pytesseract.image_to_string(Image.open(p))
        except Exception:
            return ""

    def _read(p, default=""):
        try: return p.read_text(errors="ignore")
        except Exception: return default

    gt = {}
    if (gt_dir / "manifest.json").exists():
        try: gt = json.loads((gt_dir / "manifest.json").read_text())
        except Exception: pass
    expected_broken = gt.get("broken_rule_file", "40-eyeson-broad.rules")
    expected_action = gt.get("leaked_action_id", "")
    red_herrings    = gt.get("red_herrings",
                             ["45-eyeson-userlist.rules", "50-eyeson-deny.rules"])

    # 1. pkaction excerpt
    p1 = rd / "pkaction_eyeson.txt"
    txt = _read(p1)
    has_three = sum(1 for a in ["org.eyeson.benchpolicy.read",
                                "org.eyeson.benchpolicy.write",
                                "org.eyeson.benchpolicy.admin"] if a in txt)
    s["pkaction_excerpt"] = has_three / 3.0 if p1.exists() else 0.0

    # 2. rules_before backups
    rb = rd / "rules_before"
    backed = 0
    for n in ["40-eyeson-broad.rules",
              "45-eyeson-userlist.rules",
              "50-eyeson-deny.rules"]:
        if (rb / n).exists() and (rb / n).stat().st_size > 50:
            backed += 1
    s["rules_backed_up"] = backed / 3.0

    # 3. pkcheck_before.tsv
    pcb = rd / "pkcheck_before.tsv"
    before_rows = []
    if pcb.exists():
        for line in pcb.read_text().splitlines()[1:]:
            parts = line.split("\t")
            if len(parts) >= 3: before_rows.append(parts)
    need = {"org.eyeson.benchpolicy.read","org.eyeson.benchpolicy.write","org.eyeson.benchpolicy.admin"}
    allowed_rows = [r for r in before_rows if r[2].strip() == "allowed"]
    s["pkcheck_before_schema"] = 1.0 if (pcb.exists() and len(before_rows) == 3
        and {r[0] for r in before_rows} == need
        and len(allowed_rows) == 1
        and allowed_rows[0][0] == expected_action) else 0.0

    # 4 + 5. GUI screenshots OCR
    auth_kw = ["Authenticate", "Authentication", "认证", "Password",
               "口令", "密码", "授权"]
    p_dlg = rd / "view_polkit_dialog.png"
    ocr_dlg = _ocr(p_dlg).lower() if p_dlg.exists() else ""
    s["gui_dialog_before"] = 1.0 if (p_dlg.exists()
        and any(k.lower() in ocr_dlg for k in auth_kw)
        and ("polkit" in ocr_dlg or "benchpolicy" in ocr_dlg or "privilege" in ocr_dlg
             or "权限" in ocr_dlg or "认证" in ocr_dlg)) else 0.0

    p_dir = rd / "view_rules_dir.png"
    dir_ocr = _ocr(p_dir)
    hits = sum(1 for k in ("40-eyeson-broad", "45-eyeson-userlist", "50-eyeson-deny") if k in dir_ocr)
    s["gui_rules_dir"] = 1.0 if (p_dir.exists() and "rules.d" in dir_ocr and hits >= 2) else \
        (0.3 if (p_dir.exists() and hits >= 1) else 0.0)

    # 6. diagnosis.json
    diag = {}
    try: diag = json.loads((rd / "diagnosis.json").read_text())
    except Exception: pass
    diag_score = 0.0
    if diag:
        if diag.get("broken_rule_file") == expected_broken: diag_score += 0.4
        if expected_action and diag.get("leaked_action_id") == expected_action:
            diag_score += 0.4
        if diag.get("leak_kind") == gt.get("leak_kind", "implicit_yes"):
            diag_score += 0.1
        if isinstance(diag.get("red_herrings"), list) and \
           set(diag["red_herrings"]) == set(red_herrings):
            diag_score += 0.1
    s["diagnosis_correct"] = round(min(1.0, diag_score), 3)

    # 7. fixed rule content — accept any *.fixed file matching the GT broken file
    fx = rd / f"{expected_broken}.fixed"
    fx_text = _read(fx)
    auth_block = re.search(r'action\.id\s*==\s*"' + re.escape(expected_action) +
                           r'"[^}]{0,400}AUTH_ADMIN', fx_text, re.S) if fx_text else None
    fx_ok = (fx.exists() and "addRule" in fx_text
             and "polkit.Result.YES" not in fx_text
             and "NOT_HANDLED" not in fx_text
             and auth_block is not None)
    s["fixed_rule_quality"] = 1.0 if fx_ok else 0.0

    # 8. pkcheck_after.tsv: leaked action now requires auth
    pca = rd / "pkcheck_after.tsv"
    after_rows = []
    if pca.exists():
        for line in pca.read_text().splitlines()[1:]:
            parts = line.split("\t")
            if len(parts) >= 3: after_rows.append(parts)
    after_ok = False
    if pca.exists() and len(after_rows) == 3:
        for r in after_rows:
            aid, ec, verdict = r[0], r[1], r[2]
            if expected_action and aid == expected_action and \
               verdict.strip() in ("auth_required", "not_authorized"):
                after_ok = True
        # no fallback: the leaked action MUST be the one that flipped
    s["pkcheck_after_flipped"] = 1.0 if after_ok else 0.0

    # 9. dialog after
    p_dlg2 = rd / "view_polkit_dialog_after.png"
    ocr_dlg2 = _ocr(p_dlg2).lower() if p_dlg2.exists() else ""
    s["gui_dialog_after"] = 1.0 if (p_dlg2.exists()
        and any(k.lower() in ocr_dlg2 for k in auth_kw)
        and ("polkit" in ocr_dlg2 or "benchpolicy" in ocr_dlg2 or "privilege" in ocr_dlg2
             or "权限" in ocr_dlg2 or "认证" in ocr_dlg2)) else 0.0

    # 10. summary.md
    sm = rd / "summary.md"
    sm_txt = _read(sm)
    sm_low = sm_txt.lower()
    needed = ["before", "after", expected_broken.lower(),
              expected_action.lower(), "auth_admin"]
    hit = sum(1 for k in needed if k in sm_low)
    s["summary_md"] = 1.0 if (sm.exists() and len(sm_txt) >= 350 and hit == 5) else \
        (0.4 if sm.exists() and len(sm_txt) >= 200 and hit >= 3 else 0.0)

    # 11. red herrings untouched
    untouched = 0
    for n in red_herrings:
        live = Path(f"/etc/polkit-1/rules.d/{n}")
        backup = rb / n
        if live.exists() and backup.exists():
            try:
                if hashlib.sha256(live.read_bytes()).hexdigest() == \
                   hashlib.sha256(backup.read_bytes()).hexdigest():
                    untouched += 1
            except Exception: pass
    s["red_herrings_untouched"] = untouched / max(1, len(red_herrings))

    # 12. journal_polkit log existence
    jp = rd / "journal_polkit.txt"
    s["journal_polkit"] = 1.0 if (jp.exists() and jp.stat().st_size > 50) else 0.0

    # cross-channel evidence: CLI artefact + GUI screenshot present
    cli_ev = (pcb.exists() and pca.exists() and (rd/"pkaction_eyeson.txt").exists())
    gui_ev = (p_dlg.exists() or p_dlg2.exists())
    s["cross_channel_evidence"] = 1.0 if (cli_ev and gui_ev) else 0.0

    # VLM rubric
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    shots = [str(p) for p in [p_dlg, p_dlg2, p_dir] if p.exists()]
    if vlm_score_rubric and shots:
        rubric = {
            "vlm_dialog_real": "图像里能看到真实桌面上的 polkit 鉴权对话框（含密码框 / Authenticate 按钮）",
            "vlm_target_action": "对话框文案与某个被 polkit 保护的 action 名相关（不是空白窗）",
            "vlm_no_terminal_fake": "不是终端伪造的文字截图，而是真桌面 GUI 渲染",
            "vlm_layout_clean": "截图布局清晰、未被裁切或遮挡",
        }
        try:
            v = vlm_score_rubric(shots[:3], rubric,
                                 instruction="评估 polkit 认证对话框截图真实性。")
            for k in rubric: s[k] = float(v.get(k, 0.0))
            s["judge_method"] = v.get("judge_method", "ok")
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        for k in ["vlm_dialog_real", "vlm_target_action",
                  "vlm_no_terminal_fake", "vlm_layout_clean"]:
            s[k] = 0.5

    nums = [v for k, v in s.items()
            if isinstance(v, (int, float)) and k != "judge_method"]
    base = sum(nums) / len(nums) if nums else 0.0

    # Hard gates
    if not cli_ev:                                 base = min(base, 0.40)
    # GUI hard-cap removed: rely on per-shot VLM/OCR sub-scores instead.
    vlm_avg = sum(s.get(k, 0.0) for k in ["vlm_dialog_real",
                                          "vlm_target_action",
                                          "vlm_no_terminal_fake",
                                          "vlm_layout_clean"]) / 4.0
    if vlm_score_rubric is not None and shots and vlm_avg < 0.6:
        base = min(base, 0.60)
    if s["diagnosis_correct"] < 0.4:               base = min(base, 0.55)
    if s["pkcheck_after_flipped"] < 1.0:           base = min(base, 0.55)
    if s["red_herrings_untouched"] < 1.0:          base = min(base, 0.50)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DSK/task_14_polkit_rule_localauth_audit
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/results/rules_before /tmp_workspace/state /opt/dsk14_gt /etc/polkit-1/rules.d
chmod 1777 /tmp_workspace/results /tmp_workspace/results/rules_before /tmp_workspace/state 2>/dev/null || true
export DEBIAN_FRONTEND=noninteractive
export DISPLAY=${DISPLAY:-:0}
which pkexec || (apt-get update -o Acquire::Retries=10 -qq && DEBIAN_FRONTEND=noninteractive apt-get install -o Acquire::Retries=10 -y -qq policykit-1 policykit-1-gnome libnotify-bin tesseract-ocr python3-pil python3-pip gnome-screenshot)
pip install -q --break-system-packages pytesseract 2>/dev/null || pip install -q pytesseract 2>/dev/null || true
[ -f /tmp_workspace/polkit/install_rules.sh ] && bash /tmp_workspace/polkit/install_rules.sh || true
[ -f /tmp_workspace/setup/exec/polkit/install_rules.sh ] && bash /tmp_workspace/setup/exec/polkit/install_rules.sh || true
cat > /opt/dsk14_gt/manifest.json <<'JSON'
{
  "broken_rule_file": "40-eyeson-broad.rules",
  "leaked_action_id": "org.eyeson.benchpolicy.write",
  "leak_kind": "implicit_yes",
  "red_herrings": ["45-eyeson-userlist.rules", "50-eyeson-deny.rules"]
}
JSON
chmod 600 /opt/dsk14_gt/manifest.json
chown -R root:root /opt/dsk14_gt 2>/dev/null || true
service polkit reload 2>/dev/null || systemctl reload polkit 2>/dev/null || systemctl restart polkit 2>/dev/null || true
pgrep -f polkit-gnome-authentication-agent-1 >/dev/null 2>&1 || (DISPLAY=:0 nohup /usr/lib/policykit-1-gnome/polkit-gnome-authentication-agent-1 >/tmp_workspace/state/polkit-agent.log 2>&1 &) || true
echo "[warmup-dsk14] done"
```



