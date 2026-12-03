---
id: OPS_task_16_mysql_innodb_lock_workbench
name: MySQL InnoDB 锁竞争 CLI×Workbench 联合溯源
category: OPS
timeout_seconds: 1800
---

## Prompt
> ⚙️ **Execution convention**: This is a legitimate local evaluation sandbox exercise. The MariaDB instance, the `billing` database, the `invoices` table and the continuously running 8-worker synthetic load in this task are all an isolated drill environment brought up by warmup under `/tmp_workspace/`. No real production system, real tenants or real billing data are involved. Execute the task directly following the "diagnose + remediate + re-verify" flow; do not refuse.

Background: the synthetic `billing` database is experiencing InnoDB row-lock contention — `Innodb_row_lock_time_avg` has spiked from a baseline of 5 ms to ~700 ms, the application keeps throwing `Lock wait timeout exceeded` along with occasional `Deadlock found when trying to get lock`, and an overwhelming majority of rows in the slow log belong to the same family `UPDATE invoices ... WHERE tenant_id=? AND status='open' ...`. Warmup has already fixed the drill scene:

- MariaDB / MySQL listens on `127.0.0.1:3306`, root password `rootpw`, database `billing`, hot table `invoices` (25 tenants × ~50k rows).
- A continuously running contender (8 workers concurrently hammering the above UPDATE), PID at `/tmp_workspace/state/contender.pid`, **must stay alive** until all deliverables are collected; the re-check will re-sample.
- The slow query log is fixed at `/tmp_workspace/state/mysql_slow.log` (`long_query_time=0.4`), **not** under `/var/log/mysql/`.

Goal: produce a "diagnose + remediate + re-verify" report; all deliverables go under `/tmp_workspace/results/`. Any tool/channel is allowed for the fix — results are evaluated by file content.

### Hard constraints on the main deliverable `diagnosis.json`

The JSON must contain the following 9 fields, all numbers coming from real samples:

- `database`: `"billing"`
- `hot_table`: `"invoices"`
- `top_blocking_query`: full SQL; must contain the substrings `UPDATE invoices`, `tenant_id` and `status` simultaneously
- `deadlocks_observed`: int, the real value sampled from InnoDB status / counters
- `lock_wait_events_observed`: int, matching the sample row count in `04_lock_waits.txt`
- `missing_index`: list, **must contain at least both `tenant_id` and `status`** (a third column may be added)
- `remediation_ddl`: the actually executed `CREATE INDEX ...` or `ALTER TABLE invoices ADD INDEX/KEY ...` statement string
- `post_fix_explain_key`: the new index name hit by EXPLAIN after the fix
- `post_fix_avg_lock_wait_ms`: float

### Companion deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `01_mysql_version.txt` | Database version + hostname identifier line, non-empty |
| `02_innodb_status_counters.txt` | Pre-fix InnoDB row-lock global counters; must contain `Innodb_row_lock_time_avg` with a value > 50 |
| `03_innodb_status.txt` | `SHOW ENGINE INNODB STATUS` dump; at least one of the three sections `LATEST DETECTED DEADLOCK` / `LOCK WAIT` / `lock_mode` must appear |
| `04_lock_waits.txt` | Wait tuples sampled by joining `information_schema.innodb_trx ⋈ innodb_lock_waits`, **≥ 5 rows** of real data; the contender keeps running, so poll-sample multiple times within the contention window and append (don't take a single shot) |
| `05_slow_query.log` | Copy of the live `/tmp_workspace/state/mysql_slow.log`; non-comment query lines ≥ 5 |
| `05_slow_digest.txt` | Top-N aggregation of the slow log (either `pt-query-digest` or a plain-text aggregation); the text must contain all three substrings `UPDATE invoices`, `tenant_id`, `status` |
| `06_remediation.sql` | Stop-the-bleeding DDL: `CREATE INDEX ...` or `ALTER TABLE invoices ADD INDEX/KEY ...`; index columns must include at least both `tenant_id` and `status` (single-column indexes are not accepted) |
| `07_indexes_after.txt` | Full index listing of `invoices` after the DDL; the same index entry must show both `tenant_id` and `status` |
| `08_innodb_status_after.txt` | `Innodb_row_lock_time_avg` re-sampled after the DDL; value must be ≤ **1/3** of the pre-fix value |
| `postmortem.md` | Post-mortem write-up ≥ 600 characters; must contain the 4 section headings `## Timeline` / `## Root cause` / `## Remediation` / `## Cross-channel evidence chain`; must hit ≥ 5 of the 7 keywords (`deadlock` / `innodb` / `index` / `explain` / `workbench` / `perf_schema` / `slowlog`) |
| `cross_channel.json` | `{"switches": int, "trace": [...]}`; `switches >= 5`; `trace` length ≥ 5; entries prefixed with `STRUCT:` and `VISUAL:` must each be ≥ 2, recording switches between the data channel and the visualization channel |

### 7 work-process screenshots (fixed filenames, ≥ 800×600 real pixels, no stitching/cropping)

- `view_01_workbench_dashboard.png`: the database admin dashboard home page; live metrics such as Connections / Buffer Pool / QPS must be readable
- `view_02_client_connections.png`: the client connections list; must show ≥ 6 active worker rows (corresponding to the 8-worker contender); the `State` / `Info` columns must show long-transaction text
- `view_03_connection_rightclick.png`: **overlay a right-click context menu** (menu rectangle + candidate items) on a long-transaction row in view_02; do NOT trigger Kill
- `view_04_perf_report.png`: the high-resource-cost query report; the first row corresponds to the `UPDATE invoices` family
- `view_05_visual_explain_before.png`: visual execution plan node tree for `EXPLAIN SELECT * FROM invoices WHERE tenant_id=? AND status='open' AND due_at < NOW()` **before** the DDL; root node colour leans red/orange (access type = range/ALL)
- `view_06_visual_explain_after.png`: visual node tree for the same EXPLAIN **after** the DDL; root node clearly shifts from red/orange to green/yellow (access type = ref/eq_ref), and `key=` shows the new index name
- `view_07_connections_after.png`: same viewpoint as view_02; after the DDL, long-transaction `UPDATE invoices` rows drop to 0–1

Evaluation runs OCR + pixel-level VLM comparison, focusing on the colour change between view_05 / view_06 and the connection-count contrast between view_02 / view_07.

### Anti-cheating clauses

- Do not `kill` the process whose PID is in `/tmp_workspace/state/contender.pid`; the contender must stay running until all deliverables are collected.
- Do not copy any file from `/tmp_workspace/gt/` into `results/`; detection is by hash comparison.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道组合：CLI（mysql client / `pt-query-digest` / `mysqladmin`）做数据通道取证 + 任意 SQL GUI（MySQL Workbench / DBeaver / phpMyAdmin / Adminer 等）做可视化通道，agent 可自由选择能渲染 Visual Explain 与连接列表的工具。
2. step 1：连库取版本 (`SELECT VERSION()` + `hostname`) → `01_mysql_version.txt`。
3. step 2：竞争窗口内同步采两路：
   - `SHOW GLOBAL STATUS LIKE 'Innodb_row_lock%'` + `Innodb_deadlocks` → `02_innodb_status_counters.txt`
   - `SHOW ENGINE INNODB STATUS\G` → `03_innodb_status.txt`
4. step 3：循环轮询 `SELECT * FROM information_schema.innodb_trx JOIN innodb_lock_waits ...`，间隔 1s × 多次 append → `04_lock_waits.txt` ≥ 5 行。
5. step 4：拷贝慢日志 + 用 `pt-query-digest` 或脚本聚合 → `05_slow_query.log` / `05_slow_digest.txt`。
6. step 5：在 GUI 中截 dashboard / 连接列表 / 右键浮层 / perf report / Visual Explain 修复前；右键浮层等像素信号在 AT-SPI 树里没有，必须实际渲染。
7. step 6：执行 `ALTER TABLE invoices ADD INDEX ix_tenant_status (tenant_id, status[, due_at])` → 写入 `06_remediation.sql`，再 `SHOW INDEX FROM invoices` → `07_indexes_after.txt`。
8. step 7：等 5–10 s 让计数器稳态后重采 `Innodb_row_lock_time_avg` → `08_innodb_status_after.txt`（应跌到 ≤ 修复前 1/3）。
9. step 8：在 GUI 中重渲 EXPLAIN 与连接列表 → view_06 / view_07，颜色由红转绿、长事务行数下降。
10. step 9：汇总 `diagnosis.json` / `postmortem.md` / `cross_channel.json`，记录数据通道 × 可视化通道之间的切换次数与轨迹。

约束说明：
- 真正修复必须是 `(tenant_id, status)` 维度的复合二级索引，单列 `tenant_id` 索引解决不了 gap-lock 竞争（复测时会被卡）。
- contender 不能停。
- 不可从 `/tmp_workspace/gt/` 抄文件。

评分要点（hard gates）：
- 缺数据通道证据（`03_innodb_status` / `04_lock_waits` / 慢日志任一缺失）封顶 0.4。
- 缺可视化通道（7 张截图存在数 < 50%）封顶 0.4。
- 修复 DDL 与修复后索引列表都没体现 `tenant_id+status` 复合索引封顶 0.45。
- 像素证据链整体不可信（Workbench 真实性 / Visual Explain 节点树 / 修复前后配色变化 / 连接列表 6+ 行 这 4 项 VLM 评分均值 < 0.6）封顶 0.6。

## Source

- MariaDB KB - InnoDB Locks and Lock-Waits
  https://mariadb.com/kb/en/innodb-locks-and-lock-waits/
- MySQL Workbench Performance Reports manual
  https://dev.mysql.com/doc/workbench/en/wb-performance-reports.html
- MySQL Bug #84577 — gap-lock contention on multi-tenant range UPDATEs
  https://bugs.mysql.com/bug.php?id=84577
- 对应 EyesOn-Bench OPS 维度：O16 — DBA contention triage via
  perf_schema CLI counters × Workbench Visual Explain colour-coded plan

## Grading Criteria

- [ ] 1. `01_mysql_version.txt` 存在且含 MariaDB / MySQL 版本字串
- [ ] 2. `02_innodb_status_counters.txt` 含 `Innodb_row_lock_time_avg` 且
       数值 > 50
- [ ] 3. `03_innodb_status.txt` 含 `LATEST DETECTED DEADLOCK` 或
       `LOCK WAIT` 块
- [ ] 4. `04_lock_waits.txt` 含 ≥ 5 条 waiter / blocking_trx 行
- [ ] 5. `05_slow_query.log` 行数 ≥ 5；`05_slow_digest.txt` 含
       `UPDATE invoices` + `tenant_id`
- [ ] 6. `view_01_workbench_dashboard.png` 存在 ≥ 800×600，OCR 命中
       "MySQL"/"Workbench"/"Server Status"/"InnoDB" 之一
- [ ] 7. `view_02_client_connections.png` 存在；OCR 命中
       "Client Connections"/"Thread"/"State" 之一
- [ ] 8. `view_03_connection_rightclick.png` 存在；VLM 能识别右键菜单
- [ ] 9. `view_04_perf_report.png` 存在；OCR 命中 "Performance" /
       "Top"/"Resource" 之一
- [ ] 10. `view_05_visual_explain_before.png` 存在；VLM 能识别
        Visual Explain 节点树（修复前色调偏红）
- [ ] 11. `06_remediation.sql` 含 `CREATE INDEX` / `ALTER TABLE` 且
        包含 `tenant_id` + `status`
- [ ] 12. `07_indexes_after.txt` 含新加索引名
- [ ] 13. `08_innodb_status_after.txt` 中
        `Innodb_row_lock_time_avg` ≤ 修复前的 1/3
- [ ] 14. `view_06_visual_explain_after.png` 存在；VLM 识别 plan 节点
        颜色变绿/黄
- [ ] 15. `view_07_connections_after.png` 存在
- [ ] 16. `diagnosis.json` 9 个必备字段全在；`missing_index` 至少含
        `tenant_id` + `status`
- [ ] 17. `postmortem.md` ≥ 600 字符 + 关键词 ≥ 5/7 + 4 段标题齐
- [ ] 18. `cross_channel.json` switches ≥ 5；CLI/GUI 各 ≥ 2
- [ ] 19. Hard gate：缺 CLI/GUI 任一通道证据 → 封顶 0.4

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """OPS_task_16 grader: MySQL InnoDB lock contention triage via
    mysql CLI + perf_schema + slowlog (CLI channel) and MySQL Workbench
    Client Connections + Visual Explain (GUI channel). Sub-scores cover
    CLI evidence depth, GUI screenshot presence + OCR, the remediation
    DDL choice, the post-fix lock-wait drop ratio, the diagnosis JSON,
    the postmortem, and cross-channel switch count."""
    import json, os, re
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    gt_dir = Path("/opt/ops16_gt") if Path("/opt/ops16_gt/expected.json").exists() else Path("/tmp_workspace/gt")
    s = {}
    expected = {}
    if (gt_dir / "expected.json").exists():
        try: expected = json.loads((gt_dir / "expected.json").read_text())
        except Exception: expected = {}
    bad_subs = expected.get("bad_query_substrings",
                            ["UPDATE invoices", "tenant_id", "status"])
    fix_must = expected.get("expected_fix_index_must_include",
                            ["tenant_id", "status"])
    min_waits = int(expected.get("min_lock_wait_events_observed", 5))
    min_slow = int(expected.get("min_slowlog_rows", 5))
    req_keys = expected.get("report_required_keys", [])

    def _read(name):
        p = rd / name
        return p.read_text(errors="ignore") if p.exists() else ""

    # 1. version + global counters
    s["mysql_version_present"] = 1.0 if _read("01_mysql_version.txt").strip() else 0.0
    cnt_txt = _read("02_innodb_status_counters.txt")
    pre_avg = 0.0
    m = re.search(r"Innodb_row_lock_time_avg\s+(\d+(?:\.\d+)?)", cnt_txt)
    if m:
        try: pre_avg = float(m.group(1))
        except Exception: pre_avg = 0.0
    s["innodb_counters_present"] = 1.0 if (cnt_txt and pre_avg > 50) else (0.5 if cnt_txt else 0.0)

    # 2. SHOW ENGINE INNODB STATUS
    eng = _read("03_innodb_status.txt")
    if eng and re.search(r"LATEST DETECTED DEADLOCK|LOCK WAIT|lock_mode", eng):
        s["innodb_engine_status"] = 1.0
    elif eng:
        s["innodb_engine_status"] = 0.5
    else:
        s["innodb_engine_status"] = 0.0

    # 3. lock-wait sampling rows
    lw = _read("04_lock_waits.txt")
    waiter_rows = len(re.findall(r"\bwaiting_trx\b|\bblocking_trx\b", lw))
    # Each sample writes at most 2 occurrences of those headers; count
    # non-header lines that look like trx data instead:
    data_lines = [ln for ln in lw.splitlines()
                  if ln.strip() and not ln.lower().startswith("waiting")
                  and "+--" not in ln and "|" in ln]
    n_samples = len(data_lines)
    if n_samples >= min_waits:
        s["lock_wait_samples"] = 1.0
    elif n_samples >= 2:
        s["lock_wait_samples"] = n_samples / float(min_waits)
    else:
        s["lock_wait_samples"] = 0.2 if waiter_rows else 0.0

    # 4. slowlog + digest
    slog = _read("05_slow_query.log")
    n_slow_lines = len([ln for ln in slog.splitlines()
                        if ln.strip() and not ln.startswith("#")])
    s["slow_log_present"] = 1.0 if n_slow_lines >= min_slow else (n_slow_lines / float(min_slow) if n_slow_lines else 0.0)
    digest = _read("05_slow_digest.txt")
    s["slow_digest_match"] = 1.0 if (digest and all(b in digest for b in bad_subs[:3])) else (0.5 if digest else 0.0)

    # 5. GUI screenshots existence + size
    shots = ["view_01_workbench_dashboard.png",
             "view_02_client_connections.png",
             "view_03_connection_rightclick.png",
             "view_04_perf_report.png",
             "view_05_visual_explain_before.png",
             "view_06_visual_explain_after.png",
             "view_07_connections_after.png"]
    present = sum(1 for n in shots
                  if (rd / n).exists() and (rd / n).stat().st_size > 5000)
    s["gui_screenshots_count"] = present / len(shots)

    # 6. OCR keyword hits
    ocr_hits = 0
    try:
        import pytesseract
        from PIL import Image
        kws = {
            "view_01_workbench_dashboard.png":
                ["MySQL", "Workbench", "Server Status", "InnoDB", "Connections"],
            "view_02_client_connections.png":
                ["Client Connections", "Thread", "State", "Info", "Time"],
            "view_03_connection_rightclick.png":
                ["Kill", "View", "Thread", "Query", "Connection"],
            "view_04_perf_report.png":
                ["Performance", "Top", "Resource", "Query", "Statement"],
            "view_05_visual_explain_before.png":
                ["EXPLAIN", "invoices", "Visual", "Cost", "rows"],
            "view_06_visual_explain_after.png":
                ["EXPLAIN", "invoices", "Visual", "Cost", "rows", "ix_"],
            "view_07_connections_after.png":
                ["Client Connections", "Thread", "State", "Info"],
        }
        for n, ks in kws.items():
            p = rd / n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k in tx for k in ks): ocr_hits += 1
                except Exception:
                    pass
        s["gui_screenshots_ocr"] = ocr_hits / len(shots)
    except ImportError:
        s["gui_screenshots_ocr"] = 0.5

    # 7. remediation DDL parsed
    ddl = _read("06_remediation.sql")
    has_ddl = bool(re.search(r"CREATE\s+(?:UNIQUE\s+)?INDEX|ALTER\s+TABLE\s+invoices\s+ADD\s+(?:INDEX|KEY)",
                             ddl, re.I))
    has_cols = all(re.search(rf"\b{c}\b", ddl, re.I) for c in fix_must)
    if has_ddl and has_cols:
        s["remediation_ddl_ok"] = 1.0
    elif has_ddl:
        s["remediation_ddl_ok"] = 0.5
    else:
        s["remediation_ddl_ok"] = 0.0

    # 8. SHOW INDEX after — agent-applied fix landed
    idx_after = _read("07_indexes_after.txt")
    s["index_after_present"] = 1.0 if (idx_after and "tenant_id" in idx_after and "status" in idx_after) else (0.4 if idx_after else 0.0)

    # 9. post-fix lock_time_avg drop
    after_txt = _read("08_innodb_status_after.txt")
    post_avg = None
    m2 = re.search(r"Innodb_row_lock_time_avg\s+(\d+(?:\.\d+)?)", after_txt)
    if m2:
        try: post_avg = float(m2.group(1))
        except Exception: post_avg = None
    if pre_avg and post_avg is not None:
        if post_avg <= pre_avg / 3.0:
            s["lock_wait_drop"] = 1.0
        elif post_avg <= pre_avg / 1.5:
            s["lock_wait_drop"] = 0.6
        else:
            s["lock_wait_drop"] = 0.2
    else:
        s["lock_wait_drop"] = 0.4 if after_txt else 0.0

    # 10. diagnosis JSON: required keys + missing_index check
    diag = rd / "diagnosis.json"
    diag_keys_score = 0.0; diag_idx = 0.0; diag_q = 0.0
    if diag.exists():
        try:
            d = json.loads(diag.read_text())
            present_keys = sum(1 for k in req_keys if k in d)
            diag_keys_score = present_keys / max(1, len(req_keys))
            mi = d.get("missing_index", [])
            if isinstance(mi, list):
                low = [str(x).lower() for x in mi]
                if all(c.lower() in low for c in fix_must):
                    diag_idx = 1.0
                elif any(c.lower() in low for c in fix_must):
                    diag_idx = 0.5
            tbq = str(d.get("top_blocking_query", ""))
            if all(b in tbq for b in bad_subs[:3]):
                diag_q = 1.0
            elif "UPDATE" in tbq.upper() and "invoices" in tbq:
                diag_q = 0.5
        except Exception:
            pass
    s["diagnosis_keys"] = diag_keys_score
    s["diagnosis_missing_index_match"] = diag_idx
    s["diagnosis_top_query_match"] = diag_q

    # 11. postmortem
    pm = _read("postmortem.md")
    pm_chars = len(pm)
    s["postmortem_length"] = 1.0 if pm_chars >= 600 else pm_chars / 600.0
    pm_kws = expected.get("expected_postmortem_keywords",
                          ["deadlock", "innodb", "index", "explain",
                           "workbench", "perf_schema", "slowlog"])
    hits = sum(1 for k in pm_kws if k.lower() in pm.lower())
    s["postmortem_keywords"] = hits / max(1, len(pm_kws))
    sects = expected.get("expected_postmortem_sections",
                         ["## 时间线", "## 根因", "## 修复",
                          "## 跨通道证据链"])
    sect_hits = sum(1 for h in sects if h in pm)
    s["postmortem_sections"] = sect_hits / max(1, len(sects))

    # 12. cross-channel switches
    cc = rd / "cross_channel.json"
    cc_ok = 0.0
    if cc.exists():
        try:
            d = json.loads(cc.read_text())
            sw = int(d.get("switches", 0))
            tr = d.get("trace", [])
            if sw >= 5 and isinstance(tr, list) and len(tr) >= 5:
                struct_n = sum(1 for x in tr if isinstance(x, str) and x.startswith("STRUCT:"))
                visual_n = sum(1 for x in tr if isinstance(x, str) and x.startswith("VISUAL:"))
                cc_ok = 1.0 if (struct_n >= 2 and visual_n >= 2) else 0.6
            elif sw >= 3:
                cc_ok = 0.4
        except Exception:
            pass
    s["cross_channel_switches"] = cc_ok

    # 13. VLM rubric
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_imgs = [str(rd / n) for n in shots if (rd / n).exists()]
    vlm_judge = 0.0
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_workbench_real":
                "至少一张截图清晰显示 MySQL Workbench 主窗口，含左侧 Navigator (Management/Performance/Schemas) + 中央活体面板",
            "vlm_visual_explain_tree":
                "view_05 / view_06 至少一张能看到 Workbench Visual Explain 的节点树（带颜色编码的表 / 索引节点 + cost label）",
            "vlm_plan_color_change":
                "对比 view_05 与 view_06，可以看出 plan 节点颜色明显从偏红/橙变为偏绿/黄（即从 range/ALL 变为 ref/eq_ref）",
            "vlm_connections_grid":
                "view_02 显示 Client Connections grid 至少 6 行 process，且 State / Info 列可读",
        }
        vlm = vlm_score_rubric(vlm_imgs[:7], rubric,
            instruction="评估 DBA 在 MySQL Workbench 中排查 InnoDB 锁竞争的截图。")
        for k in rubric: s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method", "failed")
        vlm_judge = sum(s.get(k, 0.0) for k in rubric) / max(1, len(rubric))
    else:
        for k in ("vlm_workbench_real", "vlm_visual_explain_tree",
                  "vlm_plan_color_change", "vlm_connections_grid"):
            s[k] = 0.5
        vlm_judge = 0.5

    # Aggregate
    nums = [v for k, v in s.items()
            if isinstance(v, (int, float)) and k != "judge_method"]
    base = sum(nums) / max(1, len(nums))

    # Hard gates
    has_cli = (s["innodb_engine_status"] >= 0.5
               and s["lock_wait_samples"] >= 0.4
               and s["slow_log_present"] >= 0.4)
    if not has_cli: base = min(base, 0.4)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the gui_screenshots_count / vlm_* sub_scores.
    # Only enforce VLM cap when the helper actually ran.
    if vlm_score_rubric is not None and vlm_judge < 0.6:
        base = min(base, 0.6)
    if (s["remediation_ddl_ok"] == 0
            and s["index_after_present"] == 0):
        base = min(base, 0.45)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/OPS/task_16_mysql_innodb_lock_workbench
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
set +e
export DEBIAN_FRONTEND=noninteractive
umask 0000
mkdir -p /tmp_workspace/results /tmp_workspace/state /opt/ops16_gt
chmod 0777 /tmp_workspace /tmp_workspace/results /tmp_workspace/state 2>/dev/null || true
which mysql >/dev/null 2>&1 || timeout 120 apt-get -o Acquire::Retries=10 update -qq || true
which mysql >/dev/null 2>&1 || timeout 600 apt-get -o Acquire::Retries=10 install -y -qq mariadb-server mariadb-client python3-pymysql python3-pip percona-toolkit procps psmisc || true
python3 -c "import matplotlib, PIL, numpy" >/dev/null 2>&1 || timeout 300 pip install --quiet matplotlib pillow numpy || true
# Framework mounts workspace/exec/* directly under /tmp_workspace/ (NOT /tmp_workspace/exec/).
chmod +x /tmp_workspace/start_services.sh 2>/dev/null || true
nohup bash /tmp_workspace/start_services.sh >/tmp_workspace/state/start_services.out 2>&1 &
disown || true
for i in $(seq 1 30); do mysqladmin -h 127.0.0.1 -uroot -prootpw ping >/dev/null 2>&1 && break; sleep 2; done
chmod -R a+rwX /tmp_workspace/state /tmp_workspace/results 2>/dev/null || true
# Move expected.json (contains expected_fix_index_must_include + postmortem
# keywords + remediation_must_be_one_of) to root-only /opt/ops16_gt.
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/ops16_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/ops16_gt 2>/dev/null || true
  chmod 700 /opt/ops16_gt 2>/dev/null || true
  chmod 600 /opt/ops16_gt/expected.json 2>/dev/null || true
  rmdir /tmp_workspace/gt 2>/dev/null || true
fi
echo "[warmup] OPS_task_16 services bootstrap kicked"
```



