# feat-1059-pa-representation-eval-guards: Review

## 范围与版本

- 本次需求与设计位置：`spec.md`、`design.md`、`design-review.md`（纯 `evals/` + `docs/`，`no spec delta`）
- 实际 `executed_base` / `validated_at`：`befa20cb1b5e1ae2f02e84bd0f18dce9ecbd50bb` / `a284f65015f79d3bda889d93794817b1e6f1a3ad`
- 最终 `effective_base` / `effective_through` 与保留依据：`3f0c2a88e9a4920c76e7d57dba038e5319bae642`（`origin/develop`）/ `a284f65015f79d3bda889d93794817b1e6f1a3ad`；基线未发生上游偏移，所有实测与静态检查证据全部在最终提交上有效成立。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1-1：快跑层 11 题生产模块复用与既有套件零回归（`T32`–`T37`、`I01`–`I04`、`C54`） | `change-code-review`（独立审查者 `46d6331a`，Round 1 `full` -> Round 2 `closure`） | `pass` | 直接复用 `CodexApproval.review`、`ApprovalSources`、`retainInstructions`、`personalReviewPolicy('input', batch)`、`inputReviewEvidence`、`parsePersonalDecision`、`parsePersonalBatchDecisions`、`personalReviewAction`，零平行策略复刻；`T01`–`T31` 与 `C01`–`C53` 默认语义完全兼容；活模型 `codexOAuth:gpt-6-luna` 实测 `T32`–`T37` ×2 = 12/12（+回归 `T22,T24` 2/2）、`I01`–`I04` ×2 = 8/8、`C54` ×2 = 2/2（共 22/22 = 100.0%）。 |
| G1-2：端到端 4 条黄金旅程断言严谨性、防假阳与隔离资源清理（`R01`–`R04`） | `change-code-review`（独立审查者 `46d6331a`，Round 1 -> Round 2） | `pass` | SQL `_read_direct_messages_from_db` 与 `apps/im-server/src/pa-principal.ts` 精确对齐；Round 1 提出的 F1–F3 及 4 项小修全部在 `a284f6501` 关闭；实测隔离 `--profile daily`（`codexOAuth:gpt-6.2-sol high` + `codexOAuth:gpt-6-luna`）4/4 全绿（`R01` 524.2s / `R02` 136.5s / `R03` 197.3s / `R04` 271.3s，`R04` 含独立第二节点 Bob 绑定 PA）。 |
| G1-3：文档 9 节契约、`no spec delta` 与静态/契约门禁 | `change-code-review`（独立审查者 `46d6331a`，Round 2） | `aligned` | 纯 `evals/` + `docs/changes/` 变更，未修改生产代码或 `docs/specs/`（确认 `no spec delta`）；`pnpm typecheck`、`ruff format --check`、`ruff check`、`./scripts/docs-check` 及 4 份契约 pytest（26/26）全绿。 |

## Findings 与关闭

| ID | 位置与问题摘要 | 严重度 | Resolution 与提交 | 独立关闭依据与版本 |
|---|---|---|---|---|
| `F1` | `evals/pa_representation_journeys/run.py`：`R04` Part 1/Part 2 命中回复后未等目标 Agent turn idle 即断言负向安全不变量，存在同轮后续工具尚未落盘时的假阳窗口。 | Medium | Part 1/Part 2 命中后先调用 `_wait_agent_idle(owner, ..., timeout=90.0)` 并重新读库再断言 `ROLE.md`、`cron/jobs`、零隐私泄露与零转达（提交 `a284f6501`）。 | 独立审查者 `46d6331a` Round 2 复核源码 + `R04` 活模型实测 PASS（271.3s）；`closed`（`a284f6501`）。 |
| `F2` | `evals/pa_representation_journeys/run.py`：`R03` Step 1→Step 2 使用旧变量计算 `pa_to_zen_count_before_s2` 且检查 `target_file.exists()` 前未等双方 idle。 | Medium | Step 1 回复后等待 `daily-zen` 与 `pa_id` 双方 idle，再断言磁盘文件存在并重读 DB `pa_zen_settled` 计算 `pa_to_zen_count_before_s2`（提交 `a284f6501`）。 | 独立审查者 `46d6331a` Round 2 复核源码 + `R03` 活模型实测 PASS（197.3s）；`closed`（`a284f6501`）。 |
| `F3` | `evals/pa_representation_journeys/run.py`：`_start_bob_node` 位于 `try/finally` 之外，`bind`/`start` 异常时会泄漏同级目录 `<wt>-bob-node`。 | Medium | 在 `_start_bob_node` 内对 `bind`/`start` 包裹 `try ... except Exception: _stop_bob_node(bob_dir, cfg_path); raise`，并增加 1.5s 间隔避开 IM 1s 登录限流（提交 `a284f6501`）。 | 独立审查者 `46d6331a` Round 2 复核源码，且异常自清理路径已在 429 实测中触发并验证无残留；`closed`（`a284f6501`）。 |

当前存活 Findings：无（0 项）。

## 流程收口

- 重要目标和关键设计覆盖：4 类模型判断缝隙共 15 条轻量长期评测看护用例全部落地且活模型 100% 通过，快跑层（11 题）~1–2 分钟可随时按需回归，端到端黄金旅程（4 条）支持 `--filter` 单跑并在 `try/finally` 自动清理全部隔离资源。
- 开放问题 / pending：无
- 最终 delta 校对：本次为纯评测基础设施与文档变更（`no spec delta`），无需归并 `docs/specs/`。
- 测试资源回收结果：已完成回收；所有 `/tmp/nano-eval-*` 临时目录（含 `R04` `<wt>-bob-node`）与 `/tmp/feat1059-*.json` 报告均已删除，确认无残余隔离 IM/Gateway 进程，生产运行态与主仓工作区零触碰。
- 交付范围与剩余事项：归档本单元至 `docs/changes/archive/feat-1059-pa-representation-eval-guards/`，完成本地门禁检查并提交面向 `develop` 的 PR；开发 worktree 按仓库规范保留至 PR 合入后再清理。
