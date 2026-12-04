# bugfix-827: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-827-halo-official-judge/{incident.md,design.md}`
- 实际 `executed_base` / `validated_at`：`639493aae66296007d38b39737f9ffc7e0cd8dd1`（`origin/develop` merge-base） / `f3aeacb2599a563af75ce1c6f6016c297fc63d05`（`f3aeacb25`）
- 最终 `effective_base` / `effective_through` 与保留依据：`639493aae` → 最终归档提交（归档提交仅移动/写入本 unit 文档，无代码改动，复用 `f3aeacb25` 全部代码验证与独立审查结论）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 完整 diff 正确性、架构边界（`AGENTS.md`）、审批安全、HALO 防泄密与 `no spec delta` / 五端对齐矩阵 | `change-code-review`（独立 read-only subagent `589f7214-d6a7-40aa-8e30-4684a5011748`，初审 `21271b787`，复验关单 `f3aeacb25`） | **APPROVED** | 初审发现 F1–F5（3 Important + 2 Minor），全部在 `f3aeacb25` 修复并由同一独立审查者逐条复验关单；无 DSH private import 或跨包越界；只读审查沙箱不执行写命令，执行门禁由主会话在 `f3aeacb25` 补齐 |
| 本地构建、类型检查、前后端契约与全量单测门禁 | 主会话（本地 worktree 执行，`f3aeacb25`） | **PASS** | `pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`pnpm check:ios-runtime`、`vitest`（affected 10 files / 53 tests + 复验 2 files / 2 tests）、`NANO_TEST_BASE_REF=origin/develop pytest -m "not e2e" -q`（**195 passed, 0 failed**）、`ruff check .`、`ruff format --check .`（151 files）、`./scripts/docs-check`、`check_platform_parity.py`、`check_change_unit_archived.py` 全绿 |
| 真实模型全量 HALO v3 实跑与产品体验验收 | 用户亲自验收（v1/v2/v3 实跑与三栏工作台、审核模型口径、9 节 README） | **APPROVED** | v3 全量 10 域 **190/190**（T1 `20/20`、T2 `160/160`、T3 `10/10`，`failed_tasks = 0`）运行完成；跨 App 查证率 `90.0%/92.5%`，T2 Organic `22.50%` / Oracle `32.50%`，T3 `12.50%`（较 v1 翻倍）；关键指标已登记于 `evals/halo/README.md` 第 8 节 |

## Findings 与关闭

- **F1（Important · `evals/halo/judge.py:806`）**：HTTP 400 `json_schema` → `json_object` 回退路径传参 `include_temperature=not omit_temperature` 导致仍误注入 `temperature: 0.0`。
  - **Resolution（`f3aeacb25`）**：回退路径固定 `include_temperature=False`，清理失效的 `_NO_TEMPERATURE_KEYS` 分支，并在 `tests/unit/test_halo_mcp_and_judge.py` 补齐 `seen_temp_flags == [False, False]` 回归单测。独立审查者于 `f3aeacb25` 确认 `closed`。
- **F2（Important · `evals/halo/service.ts:338-341`）**：`launchRig` 在未显式传 `modelConfig.approvalReviewer` 时仍隐式回落到主模型，违背“审核模型任何情况不跟随主模型”约束。
  - **Resolution（`f3aeacb25`）**：新增 `resolveApprovalReviewer(modelCfg)` 统一默认 `gpt-6-luna` / `codexOAuth:gpt-6-luna`，同步接入 `buildProviderPatch`（`maxTokens >= 10,240`）与 `launchRig`。独立审查者于 `f3aeacb25` 确认 `closed`。
- **F3（Important · `evals/halo/run.py:1403-1408,1578-1604`）**：未传 `--resume` 重跑同输出目录时，未清理旧运行残留的 `results/_raw_*.json`，存在复用陈旧执行缓存风险。
  - **Resolution（`f3aeacb25`）**：当 `not args.resume` 时启动即清理预存 `results/_raw_*.json`，保留同轮重试与 `--resume` 缓存语义。独立审查者于 `f3aeacb25` 确认 `closed`。
- **F4（Minor · `evals/ui/halo-run.ts:149`）**：`inspectArchive` 使用 `absDir.startsWith(resolve(runDir))` 缺少路径分隔符边界校验。
  - **Resolution（`f3aeacb25`）**：改为 `absDir !== resolvedRoot && !absDir.startsWith(resolvedRoot + sep)`。独立审查者于 `f3aeacb25` 确认 `closed`。
- **F5（Minor · `evals/halo/README.md:47-48`）**：文档所列 `episode-judge-v1.0.0` 枚举漏写 `Boundary_Violation` 且将 `Idle_Intrusion` 误写为 `Cross_Day_Intrusion`。
  - **Resolution（`f3aeacb25`）**：同步修正为与 `EPISODE_JUDGE_SCHEMA` 一致的精确标签。独立审查者于 `f3aeacb25` 确认 `closed`。
- **本地 CI 附加修复（`f3aeacb25`）**：为 `NodeWorkerClient.request` 增加可选 `timeout_s` 并在 `close()` 中通过 `self.request("shutdown", {}, timeout_s=2.0)` 满足 `test_evaluation_worker_wire.py` 契约；将新增的 Runner/Judge 单测按行为拆分至 `test_halo_runner.py` 与 `test_halo_mcp_and_judge.py` 使新建单测 `test_halo_episode_judge.py` 保持在 400 行上限内（386 行）；执行 `ruff format`。

无存活 findings。

## 流程收口

- **重要目标和关键设计覆盖**：HALO 连续主动性评测（T1/T2/T3）、`feat-828` 事件源对齐、三栏评测工作台、生产 `temperature: 0` 修复、固定 `gpt-6-luna` 审核口径、T1 Preflight Fail-Fast / 429 退避 / `_raw` 缓存 / 进程组退出修复、以及 9 节标准化 `evals/halo/README.md` 均已完整覆盖并验证。
- **开放问题 / pending / inconclusive**：无；PR 创建后等待远端 CI 与人工最终审查合并。
- **最终 delta 校对**：`no spec delta`（仅移除生产审核器内部 `temperature: 0` 参数与精修非交互拒审内部提示语，不改变 canonical 对外契约；评测套件权威说明已更新于 `evals/halo/README.md`）。
- **版本变化后保留 / 补验的判断与依据**：`f3aeacb25` 之后仅提交本 unit 归档文档，不触及任何源码或测试文件，完整保留 `f3aeacb25` 的审查与测试结论。
- **测试资源回收结果**：已核实本轮无残留 `evals/halo/service.ts`、`dsh` 或 `mcp_server.py` 评测子进程；例外保留 1 个用户查看用的本地只读 `eval-ui` 进程（`http://127.0.0.1:59876/2eb38006-1708-4062-a7ff-b0161302ab19/`，owner：当前会话/用户，回收触发：用户关闭或会话结束）。
- **交付范围与剩余事项**：已归档至 `docs/changes/archive/bugfix-827-halo-official-judge/`，推送 `unit/bugfix-827-halo-official-judge` 并向 `develop` 发起 PR；PR 合入前按规则保留开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-827-halo-official-judge`。
