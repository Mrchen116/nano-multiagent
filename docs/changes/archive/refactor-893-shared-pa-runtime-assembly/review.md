# Review — refactor-893-shared-pa-runtime-assembly

## Verdict

- **Status**: **Approved** (`0 CRITICAL` / `0 WARNING` / `0 findings`)
- **Reviewed Range**: `origin/develop..38f295dd8`（branch `unit/refactor-893-shared-pa-runtime-assembly`）
- **Independent Reviewer**: G1 `change-code-review`（独立只读审查者 `3bb2f1e7-a81b-4318-bfb2-db4efe611985`）
- **Date**: `2026-12-08`

## 审查范围与覆盖结论

1. **共享 PA 运行时装配与 `EvaluationChat.attachTaskRuntimeHooks`（通过）**
   - `packages/personal-assistant/src/runtime-assembly.ts` 集中封装 `GlobalAgent`、`TaskContext`、`TaskExecution`、可选 `eventSources` 与必填决策字段 `proactive: false | PersonalAssistantProactiveOptions`（带重载返回类型收窄）；构造期不提前设置 `hostClock`，保留生产壁钟 watcher，显式调用 `useClock(now)` 时原子切换全部时钟组件；`tickLogicalClock`（默认 `runProactive = true`、`runBackground = false`）与 `handleTaskExecutionChanged`（默认 `recover = false`、`reset = false`）完整保留生产与离线评测语义；拆分 `stopWatchers()` 与幂等 `stop()` 保持 Node 停机顺序。
   - `apps/im-server/src/evaluation.ts` 新增 `attachTaskRuntimeHooks`，对 `taskRuntimeHooks` 做按字段浅合并，不覆盖构造期传入的 `state` 等钩子。
   - `apps/node/src/main.ts`、`evals/halo/service.ts`、`evals/dolphinbench/service.ts`、`evals/owner-chat-product.ts` 全部迁移至共享装配，零前置空引用、零依赖红线违规。
2. **合约测试防旁路守卫（通过）**
   - `tests/contract/test_evaluation_worker_wire.py` 落实两层静态校验：扫描 `apps/node/src/main.ts` 与 `evals/` 全部 23 个非测试 JS/TS 文件（剥离单行/块注释），禁止裸实例化 `GlobalAgent` / `TaskContext` / `TaskExecution` / `ProactiveCoordinator`，并显式断言 4 个 PA 宿主入口调用 `assemblePersonalAssistantRuntime(`。
3. **克制流程规则与评测 README 同步（通过）**
   - `docs/development/change-workflow.md` 新增 7 行《离线评测底座同步》小节，仅在触及 PA 装配或离线评测底座时生效，不新增人工矩阵或豁免样板，兼容 9 节契约与 legacy 套件。
   - `evals/halo/README.md`（§5/§9）、`evals/dolphinbench/README.md`（§5/§9）与 `evals/memory/README.md`（既有《边界与维护位置》）已同步。

## 契约层增量校对

- `docs/specs/gateway/`: `no spec delta`（`aligned`）
- `docs/specs/im/`: `no spec delta`（`aligned`）

## 验证证据（HEAD `38f295dd8`）

- `pnpm --filter @nano/node... build && pnpm --filter @nano/im-server... build && pnpm --filter @nano/dsh-integration... build` — **Passed**
- `npx tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck evals/halo/service.ts evals/dolphinbench/service.ts evals/owner-chat-product.ts` — **Passed**
- `npx vitest run packages/personal-assistant/tests/runtime-assembly.test.ts packages/personal-assistant/tests/prospective-waiting.test.ts packages/personal-assistant/tests/proactive-coordinator.test.ts packages/personal-assistant/tests/task-execution.test.ts apps/im-server/tests/evaluation-logical-clock.test.ts apps/im-server/tests/evaluation.test.ts apps/im-server/tests/prospective-waiting.test.ts evals/memory packages/dsh-integration/tests/evaluation-halo-rollover.test.ts packages/dsh-integration/tests/dolphinbench-approval.test.ts` — **13 files / 31 tests passed**
- `npx vitest run apps/node/tests/logical-clock.test.ts apps/node/tests/node-rpc.test.ts` — **2 files / 8 tests passed**
- `./scripts/docs-check` — **Passed**（250 Markdown / 75 routes）
- `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/refactor-893-shared-pa-runtime-assembly` — **Passed**
- `ruff check . && ruff format --check .` — **Passed**
- `pytest -q tests/contract/test_evaluation_worker_wire.py tests/contract/test_runtime_dependency_contract.py tests/contract/test_eval_suite_readme_contract.py tests/unit/test_halo_*.py` — **46 passed**

## 限制与未验证项

- 本次为内部装配重构与流程文档收敛，未触发消耗外部模型预算的真实 LLM 评测或生产常驻守护进程演练；生产壁钟模式 `hostClock === false` 与两段式停机顺序已由代码审查、构建与现有单测核实。

## Findings

无（`[]`）。
