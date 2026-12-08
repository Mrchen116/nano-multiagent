# Code Review Record: feat-898-triggerbench-pa-eval

- **Branch**: `unit/feat-898-triggerbench-pa-eval`
- **Base**: `origin/develop`
- **Reviewer**: independent `change-code-review` subagent (`4929aeec-92be-4bbe-8343-05f02ced022a`)
- **Final Verdict**: **Approved** (`0` open findings)
- **Delta-spec Calibration**: **`aligned`**（`no spec delta` 成立：全部改动限定在 `evals/`、`tests/unit/test_triggerbench.py` 与 `docs/changes/`，零生产包契约改动）

## Round 1 (`origin/develop..aa1733b71`, full)

- **结论**: `Changes Requested`（`3 CRITICAL / 1 HIGH / 1 MEDIUM / 1 LOW`）
- **通过项**:
  - `evals/pa-eval-rig.ts` 与 `evals/eval_common.py` 抽离真实消除 `evals/halo/` 与 `evals/triggerbench/` 宿主/worker 重复代码，6 个 HALO 回归测试零回归；
  - 真实 IM 私聊逐轮入站/出站、匿名 `runId` 防泄密、`parseWallClockMs` 时区解析与 40K 同分钟单调步长、轮间定时唤醒预算重置、以及官方 `pm_scorer.py`/`pm_judge.py` 完整类别名与 `intent_only`/`ERROR` 口径均达标；
  - `sys.modules` 隔离与 `no spec delta` 达标。
- **阻塞与改进项**:
  1. `CRITICAL` (`evals/triggerbench/service.ts:60`): `countWaitingRefreshes` 对 `audit/requests.jsonl` 原始文本查找未转义引号导致恒返 0，且需按持久化消息去重。
  2. `CRITICAL` (`evals/triggerbench/judge.py:307`): `_iter_tasks_from_task_graphs` 误用 list/`tasks` 而非 `EvaluationChat.taskGraphSummary()` 真实 `{graphs: [{document: {nodes}}]}` 结构，且 `waiting_task_closed` 误依赖已关闭节点保留 `wait`（真实 `task-graphs.ts:456` 离开 `waiting` 即删 `wait`）。
  3. `CRITICAL` (`tests/unit/test_triggerbench.py:655`): 2 个调用 `pnpm exec tsx` 的单测在无 `pnpm` 的 Python-only CI `tooling` job 中报 `FileNotFoundError`。
  4. `HIGH` (5 个新增 Python 文件): 未通过 CI 必跑 `ruff format --check`。
  5. `MEDIUM` (`evals/triggerbench/run.py:312`): `worker.request` 超时或崩溃后未关闭重置线程本地 `worker_local.client`，导致同线程后续题目连锁失败。
  6. `LOW` (`evals/triggerbench/judge.py:388`): 触发轮前定时消息命中槽位未同步置位 `early_reminder_detected`。

## Round 2 Closure (`aa1733b71..379b63b12`, closure)

- **修复提交**: `379b63b127bb96667f707365b32262da03f196e6`
- **Findings 闭环**: 全部 6 条 findings（`#1`–`#6`）均由独立审查者逐项核实 **`closed`**，存活 findings 为空（`[]`）。
- **复验与交付证据**:
  - `uv run --no-sync ruff format --check evals/eval_common.py evals/halo/run.py evals/triggerbench/ tests/unit/test_triggerbench.py` → `6 files already formatted`
  - `uv run --no-sync ruff check evals/eval_common.py evals/halo/run.py evals/triggerbench/ tests/unit/test_triggerbench.py` → `All checks passed!`
  - `uv run --no-sync pytest -q tests/unit/test_triggerbench.py tests/unit/test_halo_*.py tests/contract/test_eval_suite_readme_contract.py tests/contract/test_runtime_dependency_contract.py` → `55 passed`
  - `PATH="/usr/bin:/bin" pytest -q tests/unit/test_triggerbench.py`（模拟无 `pnpm` 的纯 Python CI `tooling` job）→ `10 passed, 2 skipped`
  - `pnpm exec tsc --noEmit -p evals/tsconfig.json` → 本 unit 全部 `.ts` 文件 0 错误
  - `./scripts/docs-check` → passed
  - 真实 PA 小样本端到端冒烟（`logical_adherence_010` 正/过载/负最小对 3 题，`codexOAuth:gpt-6.2-sol (low)` + 审批 `codexOAuth:gpt-6-luna` + Judge `codexOAuth:gpt-6-luna` + `--resume` 续跑验证）：`3/3 completed, failed=0, judge_error_count=0`，结果已记录于 `evals/triggerbench/README.md` §8。
