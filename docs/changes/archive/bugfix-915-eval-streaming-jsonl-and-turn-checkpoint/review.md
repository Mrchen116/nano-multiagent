# Independent Code Review: `bugfix-915-eval-streaming-jsonl-and-turn-checkpoint`

- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)
- **Reviewed HEAD**: `6b067ca5d88d2746cfac9a305011bcf30d43955c` (base `origin/develop` @ `b03533c65`)
- **Date**: 2026-12-10

## 审查结果汇总

| 审查项 | 核验依据 | 结果 |
|---|---|---|
| `audit/requests.jsonl` 全量流式化与资源清理 | `forEachJsonlRow` 覆盖 `pa-eval-rig.ts`、`triggerbench/service.ts`、`prospective/service.ts` 三处，`evals/` 无遗漏同步读点，`finally` 释放流句柄 | Approved |
| `progressPath` 匿名性与逐轮落盘 | 使用匿名 `runId`（`tb_<sha1[:12]>`），通过双端防泄露守卫，每轮 `appendFileSync` 即时落盘 | Approved |
| `handleRunCase` 关停/归档顺序与异常保档 | `closeRigOnce()` → `tryExportArchive()` → 容错 `countWaitingRefreshes()`；异常路径在 `turnRecords.length > 0` 时尽力保档且不掩盖原错 | Approved |
| `memory_pollution_suspected` 去模板头与词边界匹配 | 模板行与 `memory-documents.ts` 一致，ASCII 词边界消除 `"ship"` 命中 `"relationships"` 误报，未改动官方评分口径 | Approved |

## 独立验证命令

- `pnpm exec vitest run evals/pa-eval-rig-streaming.test.ts evals/pa-eval-rig.test.ts evals/prospective/service.test.ts` → 3 files, 14 passed
- `uv run pytest tests/unit/test_triggerbench_*.py tests/unit/test_halo*.py tests/contract/test_runtime_dependency_contract.py` → 55 passed
- `uv run ruff check` → All checks passed
- `pnpm exec tsc -p evals/tsconfig.json --noEmit` → 0 errors
- `./scripts/docs-check` → passed

## Non-blocking Findings（均已在归档前补齐硬化并复验）

1. **[Low / Resolved]** `evals/triggerbench/service.ts`：`progressPath` 初始化前移至 `launchPaEvalRig` 之前，避免初始化异常跳过内层 `finally` 关闭 `rig`，并防止早期失败关联旧进度文件。
2. **[Low / Resolved]** `evals/triggerbench/run.py`：重跑非 `--resume` 跳过 case 前清理同名旧 `archives/<run_id>` 目录，避免 0 轮即失败时误关联上一轮旧归档。

### Verdict: Approved
