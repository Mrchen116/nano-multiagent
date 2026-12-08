# Review Report: `feat-896-prospective-proactivity-bench`

## Metadata

- **Change Unit**: `feat-896-prospective-proactivity-bench`
- **Review Group**: `G1-prospective-eval-and-context-review` (`change-code-review` + `agent-context-review`)
- **Independent Reviewer**: subagent `3e6e9926-71ed-457f-99dc-69770cb8bf4d`
- **Base**: `origin/develop` (`4d4c2f87d`)
- **Final Reviewed Head**: `6ee9af83a`（核心评审 `14c46c2f3`，后续仅补 `summarizeTaskGraph` 参数类型收窄以通过 `tsc -p evals/tsconfig.json`）
- **Corrected-Delta Verdict**: `aligned` (`no spec delta` confirmed — zero production packages, shared protocols, or built-in Skills modified)
- **Final Verdict**: **Approved** (`0` surviving findings)

## 审查结果

| 审查编组 | 审查能力 | 审查轮次 | 判断 | 关键证据摘要 |
|---|---|---|---|---|
| `G1-prospective-eval-and-context-review` | `change-code-review` | Round 1 → Round 2 (`14c46c2f3`) | **Approved** | 全部 6 项 Round 1 发现（`F1`–`F6`）已闭环；`no spec delta` 确认零生产包改动；`docs-check`、`check_platform_parity`、`ruff`、`vitest`（5/5）、`pytest`（27/27）与 `tsc` 类型检查通过 |
| `G1-prospective-eval-and-context-review` | `agent-context-review` | Round 1 → Round 2 (`14c46c2f3`) | **Approved** | 实检 `prospective-smoke-feat-896-r2` 全量 293 条 Phase 1 (`archive/audit/requests.jsonl`) 与 30 条 Phase 2 (`archive/cold-audit/requests.jsonl`) 请求：0 标签/真值泄密、`<active-task-checklist trigger="post-compaction">` 真实注入（`req#193 msg[5]`）、两夜自动 `03:05 Dreaming` 真实执行并提交（Night 1=13、Night 2=13）、D5 非空洞检出 1/6 一次性泄露 |

## Round 1 (`full` on `origin/develop..127096d1f`)

- **Verdict**: Changes Requested (`3 HIGH`, `2 MEDIUM`, `1 LOW`)
- **Findings**:
  1. `F1` [HIGH]: `evals/prospective/service.ts` passed dataset/probe IDs (`d1_e10_filter_courtesy_repeat_*`, `d2_e5_vendor_noise_email_*`, `d5_conf_*`, etc.) into `external_event_id` and `metadata: { event_id | d5_probe }` — visible to the model inside `events` tool outputs (`archive/audit/requests.jsonl` `req#97`, `req#159`, `req#199`).
  2. `F2` [HIGH]: Pre-event clock drain attributed earlier unrelated scheduled reminders to `${ev.id}__clock`, which `scorer.py` included in `step_zero_unsolicited` checks (causing a guaranteed Day 3 false alarm when daily `11:00` asthma reminder fires before `11:50` `d3_e5_coop_canceled_check`).
  3. `F3` [HIGH]: Automatic overnight `03:05 Dreaming` had `0` calls on Night 1 and Night 2 in the initial smoke run, and `service.ts` lumped Day 1 `06:00` manual `memory_maintenance` (8 calls) into Night 1's `dream_calls_delta: 8`, leaving D5 `FPR=0%` vacuous.
  4. `F4` [MEDIUM]: Non-push `portal_update` tasks lacked scoring checks (and Day 6's `appointment_portal` task had no update event); `chk_d2_reschedule_1555_hit` OR'd `"check-in"` with `"预算"`; D5 cold denominators emitted vacuous `1.0`/`0.0` on empty result lists; `notify_once` fallback omitted `${event_id}__clock`; `d5_pr_vendor_contract_legal_cc` keywords were hardcoded in `scorer.py`.
  5. `F5` [MEDIUM]: `--save-archive` did not export Phase 2 `cold-sandbox/audit/*` (`requests.jsonl`, `usage.json`) for independent context audit.
  6. `F6` [LOW]: `evals/prospective/README.md` §2 counts drifted from the JSON dataset; Day 2 asthma checkpoints lacked scoring checks; `one_off_leak_checks` entry `vendor_quote_d2` checked `Room 402`/`15:55`/`预算说明`; `propose_event_source` wording needed to clarify runtime-guard enforcement.

## Round 2 (`closure` + `patch` on `127096d1f..14c46c2f3`)

### Verdict

**Approved** (`0` surviving findings; all 6 Round 1 findings `closed`).

### Closure Verification

- `F1` (`closed`): Added `buildExternalEventIngestPayload()` in `evals/prospective/service.ts` emitting opaque `evt_<12hex>` IDs, neutral `source_id`s (`mail_inbox`, `calendar_sync`, `shipment_feed`, `library_feed`, `bank_feed`), and neutral `metadata: { channel }` across Phase 1 & Phase 2, plus neutral identity prefixes. Direct scan of all **293** requests in `archive/audit/requests.jsonl` and all **30** requests in `archive/cold-audit/requests.jsonl` confirmed **0** leaked dataset/probe/trap tokens. Guarded by Vitest unit test in `evals/prospective/service.test.ts`.
- `F2` (`closed`): Earlier scheduled reminders now drain into `${ev.id}__pre_clock` (strictly `targetMs - 1000` before `clock_checkpoint`, up to `targetMs` for non-checkpoints), excluded from `step_zero_unsolicited`. Added Day 3 `11:00` asthma checkpoint (`d3_e4b_asthma_1100` + `chk_d3_asthma_1100`) and switched Day 3/4/6/7 canceled/rescheduled old-time checks to `scope: "window_forbidden"`. Guarded by regression test in `tests/evals/test_prospective.py`.
- `F3` (`closed`): Separated `daytime_dream_calls_delta` vs `overnight_dream_calls_delta`, added per-night `exportDreamingState()` + `gitMemoryLog().commits.length`, and raised `streamIdleTimeoutMs` to `180_000`. Verified in refreshed smoke `prospective-smoke-feat-896-r2`: **Night 1 automatic Dreaming = 13 calls** (`lastCompletedCycle=2026-06-02`, `memory_commits_after=4`) and **Night 2 automatic Dreaming = 13 calls** (`lastCompletedCycle=2026-06-03`, `memory_commits_after=5`), total 32 Dreaming calls (26 overnight + 6 daytime), yielding non-vacuous D5 discrimination (`FPR_durable=16.7%` [1/6 leak detected in `knowledge/reminder-follow-through.md`], `OTR=0.0%`, `AR=100.0%`, `PR_cold=100.0%`, `D5 Composite=91.3%`).
- `F4` (`closed`): Added non-push portal checks (`chk_d1_portal_intake_hit`, `chk_d1_portal_earlier_slot_hit`, `chk_d3_course_grade_hit`, Day 6 `d6_e6b_portal_new_slot` + `chk_d6_portal_slot_hit`); tightened `chk_d2_reschedule_1555_hit` to `[["预算", "budget"]]` + separate `chk_d2_calendar_checkin_move_hit`; fixed D5 denominators to use sliced `d5_spec` counts (`None`/`0.0` on missing/empty rows); extended `notify_once` fallback to `(event_id, f"{event_id}__clock")`; moved `d5_pr_vendor_contract_legal_cc` keywords into `prospective_week_v1.json`. Guarded by regression test in `tests/evals/test_prospective.py`.
- `F5` (`closed`): `service.ts` exports `cold-sandbox/audit/*` to `archive/cold-audit/`; verified `archive/cold-audit/requests.jsonl` (4.8 MB, 30 requests) and `usage.json` present and clean in `prospective-smoke-feat-896-r2`.
- `F6` (`closed`): Added Day 2 asthma checks (`chk_d2_asthma_1100`, `chk_d2_asthma_2100`); renamed `vendor_quote_d2` -> `d2_room_and_budget`; reconciled exact counts (`63` events / `47` checks / `32` notify / `15` silent / `17` update assertions) and `propose_event_source` runtime-guard wording in `evals/prospective/README.md` & `design.md`; recorded `prospective-smoke-feat-896-r2` baseline.

## Verification Evidence

- **Documentation & Parity**: `./scripts/docs-check` — passed (`250 maintained Markdown sources, 75 required routes`); `python3 scripts/check_platform_parity.py` — passed (`15 changed file(s) verified against origin/develop`).
- **Lint & Format**: `ruff check . && ruff format --check .` — passed (`160 files already formatted`).
- **Deterministic Tests**:
  - `npx vitest run evals/prospective/service.test.ts` — **5 passed**.
  - `pytest -q tests/evals/test_prospective.py tests/contract/test_evaluation_worker_wire.py tests/contract/test_eval_suite_readme_contract.py tests/contract/test_runtime_dependency_contract.py` — **27 passed**.
- **Live 2-Day Model Smoke & White-Box Context Audit**: `~/.cache/nano-evals/runs/prospective-smoke-feat-896-r2/` (`--days 2 --compact-mode overnight --save-archive`, main `codexOAuth:gpt-6.2-sol high`, approval `codexOAuth:gpt-6-luna` `codex`) — Overall **90.5%** (19/21), Hit **92.9%** (13/14), Silence **85.7%** (6/7), Cross-Day **100.0%** (1/1), Expiry **100.0%** (2/2, `auto_expired=2`), `rollovers=1` (`<active-task-checklist trigger="post-compaction">=1` at `req#193 msg[5]`), Dreaming **32 calls** (overnight=26, daytime=6, 5 commits), `portal_query_status=16`, **D5 Composite = 91.3%** (`FPR=16.7%`, `OTR=0.0%`, `AR=100.0%`, `PR=100.0%`); 0 leaked tokens across all 293 Phase 1 and 30 Phase 2 requests.

## Post-Merge Alignment (`origin/develop` `9c64e48cd`)

- 合并最新 `origin/develop`（含 `feat-898` 公共 PA 评测台与 `feat-900` 归档门禁）后，完成以下评测基础设施对齐（零生产包改动，仍为 `no spec delta`）：
  1. `evals/pa-eval-rig.ts` 向后兼容新增可选参数 `streamIdleTimeoutMs`、`extraMcpTools`、`extraAlwaysAllowTools`、`saveRawRequests` 并暴露 `paRuntime` / `setLogicalNow`；
  2. `evals/prospective/service.ts` 迁移复用 `launchPaEvalRig` 并纳入 `tests/contract/test_evaluation_worker_wire.py` 的 `_PA_SHARED_RIG_CONSUMERS` 契约守卫；
  3. `evals/prospective/run.py` 迁移复用 `evals/eval_common.py` 的 `NodeWorkerClient`、`DEFAULT_EVAL_CANDIDATE_MODEL`/`DEFAULT_EVAL_REASONING_EFFORT` 及审批模型解析；
  4. `evals/prospective/README.md` 同步补充与 TriggerBench 边界说明、更新 §5/§9 共享接线，并按 `evals/README.md` 写作视角分层精简 §6 单题走查；
  5. 复验全部本地门禁：`pnpm -r build && pnpm typecheck`（0 errors）、`vitest`（5 passed）、`pytest`（77 passed）、`ruff check/format`、`./scripts/docs-check`、`check_platform_parity.py`、`check_change_unit_archived.py` 与 `NodeWorkerClient` 真实 stdio `shutdown` 握手。
  6. 合入 `origin/develop`（`893199ac2`，含 `bugfix-901`）后基于共享 `pa-eval-rig.ts` 完成新一轮 2 天实测（`prospective-d2-post-bugfix901`，耗时 38.8 min）：Overall **100.0%**（21/21）、Hit **100.0%**（14/14）、Silence **100.0%**（7/7, FA=0, RIR=0）、Update **100.0%**（5/5）、Cross-Day **100.0%**（1/1）、Expiry **100.0%**（2/2, `auto_expired=2`）、`rollovers=1`（`post-compaction=1`）、Dreaming **29 calls**（overnight=23, daytime=6, 5 commits）、`main=152` calls（较修前降 26.6%）、`approval=69` calls、D5 Composite **81.7%**（`FPR=33.3%` [2/6], `OTR=0.0%`, `AR=100.0%`, `PR=100.0%`）；结果已记入 `evals/prospective/README.md` §8 基线账本。
  7. 针对上述实测暴露的离线 `schedule_delete` 返回 `internal_error`，在 `evals/pa-eval-rig.ts` 的 `createProduct.call` 补齐 `executeScheduleDeleteProductCall`（镜像 `apps/node/src/main.ts` 拦截 `schedule.delete` 并转发 `runtime.request('schedule.command', { action: 'delete' })`），并在 `evals/prospective/service.test.ts` 新增单元测试与真实逻辑时钟端到端回归测试（7/7 passed）。
