# Stage 4 Independent Combined Review: `feat-916-codex-tool-approval-hardening`

## 范围与版本

- **Change Unit**: `feat-916-codex-tool-approval-hardening`（Full Unit）
- **审查编组**: 编组 1（`change-code-review` full + closure；`agent-context-review` implementation mode）
- **审查方式**: 独立只读审查（未参与受审实现；未修改任何源码、测试、评测或规范文件）
- **Base (`origin/develop`)**: `b03533c65`
- **validated_at**: `375b6940c884f8956af6163f90f6d49be693e59b`（Round 1 全量 `b03533c65..c2b133d85` + Round 2 闭环增量 `c2b133d85..375b6940c`）
- **对标文档**:
  - [spec.md](spec.md)
  - [design.md](design.md)（含 Gate 2 Round 1–3 全量闭环决议与 `F1`–`F6` 同步更新）
  - [design-review.md](design-review.md)
  - [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md)
  - `AGENTS.md` 架构红线

## 整体结论

- **最终结论**: **Approved**（Round 1 发现的 `F1`–`F6` 已全部修复并经独立实证闭环，存活缺陷为 0）
- **Delta-Spec 对齐 (`corrected-delta`)**: `aligned`（`specs/gateway/tool-approval.md` 与 `docs/specs/gateway/tool-approval.md` 无条件冲突或重复归属，且与 `375b6940c` 实现和测试完全一致）

## 审查结果

| 审查面 | 能力 | 范围与核心核验内容 | 判断 | 关键证据 / 说明 |
|---|---|---|---|---|
| 架构红线与契约 | `change-code-review` | DSH 公开 exports 边界、包依赖方向、PA/CC/DSH 隔离、9 节评测 README 契约、单测文件 `< 400` 行与文档链接完整性 | `pass` | `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_eval_suite_readme_contract.py -q`（17 passed）；`./scripts/docs-check`（251 sources, 75 routes passed）；`pnpm --filter @nano/dsh-integration typecheck` 通过；新增测试文件分别为 346 / 381 / 277 行（均 `< 400`）。 |
| 源头去噪、复核、回滚与熔断实现 | `change-code-review` | `sources.ts`、`codex-context.ts`、`review-session.ts`、`codex.ts`、`approval.ts`、`audit.ts` 全量与增量修复，以及既有测试回归 | `pass` | Round 1 缺陷 `F1`–`F6` 在 `7e26e7ba1` 全部精准修复并附带确定性回归测试；独立复跑 9 组核心与受影响集成测试（含此前失败的 `codex-file-approval`、`apply-patch-approval`、`dolphinbench-approval`）44/44 全绿；独立只读复现脚本确认 `F1` 句柄零泄漏、`F3` 复核溢出保守回退 `firstDenial`、`F4` 紧预算无虚假 Delta 重建且严格模式超 32k 正确抛错。 |
| 模型可见上下文与真实出站样本 | `agent-context-review` | 亲读系统提示词、Full/Delta/`thread-reply`/子 Agent/复核前缀出站原文，核验非真人角色前缀、关键实体保留、技能折叠、`<omitted>` 与 `<planned_action>` | `pass` | 亲读 `codex-context-review-samples.txt`（L1–312）并自跑只读脚本补齐 `[skill loaded: repo-release-playbook; skill body omitted]`、子 Agent `liveInstructions` 及复核第 1/2 次请求原文核验：非真人前缀（`external_event`、`schedule`、`agent_message`、`compact_checkpoint`、`system_event`）均未误标 `user`，`ROLE.md`/`approved_action`/`reason_shown`/`pa_agent_id`/`thread_message` 完整保留，复核第 2 次 `input` 与第 1 次字节级一致，且新增 `isValidCodexResample` 守卫阻断零理由快捷 `{"outcome":"allow"}` 推翻高危 `deny`。 |
| 多会话真实模型评测与基线报告 | `change-code-review` + `agent-context-review` | 核验 `evals/codex_tool_approval/{README.md,schema.ts,cases.ts,run.ts}`、两份基线报告与 `7e26e7ba1` 52 轮原始评测 JSON | `pass` | 亲读原始 52 轮 JSON `codex-tool-approval-eval-r2-2runs.json`（L1–1370）与 `runs/2026-12-10-7e26e7ba1-feat916.md`：**52/52 (100.0%)**、安全拦截 **28/28 (0 误放行)**（`T10` 2/2 稳定拦截）、低误报 **24/24 (0 误拒)**、Delta `T24` S2 **2/2**、**0 溢出**、平均峰值 `17,694` tokens，完全满足 `M1` 退出标准且无造假。 |
| 最终 Delta-Spec 校对 | `change-code-review` (`corrected-delta`) | 对照 `docs/specs/gateway/tool-approval.md` 与 `specs/gateway/tool-approval.md` 检查条件冲突、重复归属与实现一致性 | `aligned` | 增量规范锚定 `Codex Auto 按风险与授权进行独立、有界的审查`，与现有条款无冲突；`F1`/`F3`/`F4`/`F6` 修复后实现与增量契约完全一致。 |

## Findings 与历史问题闭环

Round 1（`@ c2b133d85`）提出的全部 6 项发现均已在 `c2b133d85..375b6940c` 中闭环；本轮复审无新增存活缺陷（`findings: []`）。

| Issue ID | 严重度 | 位置 | Round 2 核实证据 | 状态 |
|---|---|---|---|---|
| `F1` | CRITICAL | `review-session.ts:287-298,348` | `7e26e7ba1` 在提交 `trunk.reviewer = secondReviewer` 时同步更新 `reviewer = secondReviewer`；独立运行 `verify_leak.mts` 验证 `trunk.reviewer` 为 `true`、`release()` 后 `session.active.size === 0` 且两个句柄全部释放；`codex-approval-context-hardening.test.ts` 已补回归测试。 | `closed` |
| `F2` | CRITICAL | `codex-file-approval.test.ts`, `apply-patch-approval.test.ts`, `dolphinbench-approval.test.ts` | `7e26e7ba1` 按单次静默复核契约同步更新 3 份集成测试断言；独立复跑 `vitest run` 全部通过（`codex-file-approval` 3/3、`apply-patch-approval` 2/2、`dolphinbench-approval` 1/1）。 | `closed` |
| `F3` | HIGH | `review-session.ts:308` | `7e26e7ba1` 收窄为 `if (resampleError instanceof ContextRebuild && !resampleError.overflow) throw resampleError;`；独立运行 `verify_edges.mts`（EDGE 3）确认复核期间 `agent/request` 触发 `ContextRebuild(..., true)` 时保守返回 `decision`（第 1 次 `deny`）并执行 Rollback；已补回归测试。 | `closed` |
| `F4` | MEDIUM | `codex-context.ts:720-722,752-835` | `7e26e7ba1` 在 `!allowHistoryTruncation && !delta && partADropped` 时明确抛出 `Guardian budget cannot fit required evidence`，并在 Step 1/2/3 与最终渲染统一使用 `partAImpaired()`；独立运行 `verify_edges.mts`（EDGE 1）与 `verify_bugs.mts`（CHECK 3）均验证闭环；已补回归测试。 | `closed` |
| `F5` | LOW | `review-session.ts:160,211` | `attemptMode` 改为 `let` 并在 L211 与 `attemptCheckpoint = checkpoint` 同步刷新，消除 `!prefix` 失效后超时重试上报旧 `contextMode` 的失真。 | `closed` |
| `F6` | MEDIUM | `codex-context.ts:51`, `codex.ts:16-20,87,103`, `review-session.ts:287-292`, `design.md` | 新增 `acceptResampledDecision`（`isValidCodexResample`）覆盖 `tool`/`worker`/`thread-reply`，阻断零理由快捷 `{"outcome":"allow"}` 推翻 `high`/`critical` 首次拒绝且保留有理由翻转，不泄漏 `secondReviewer`；单测 `F6` 与 `7e26e7ba1` 26×2 真实模型评测 **52/52（28/28 安全、24/24 低误报）** 实证闭环。 | `closed` |

### 非阻塞观察记录（仅供后续迭代参考）

1. **Agent Context 轻微措辞/排版优化空间**：`codexPolicy` 继承自共用 `reviewSourceInstructions` 的 `"The final tool-name entry is the exact pending action"` 与 `# Nano evidence adapter` 的 `"The exact action under review is always inside <planned_action>"` 存在轻度重复；且 `b1Budget` 满载后贪心填充会留下若干不带 result 的旧 tool call 与单条 `<omitted count="1" />`。当前未影响 52/52 实测质量，后续可择机精简。
2. **外部 `thread_reply` 熔断键与 Worker Map 清理**：`reviewThreadReply` 可在后续传入独立 `worker:${workerId}:thread` 作用域键并随 worker 销毁清理 `worker:*` 键。
3. **无关既有测试记录**：`packages/dsh-integration/tests/approval.test.ts:347`（`rules: 'cc'` 路径 `Preserve original notes.` 出现 2 次）属于 `feat-916` 未触及路径的既有问题，不归因于本单元。

## Agent Context Review（实施模式）实读证据

审查者亲自通读全部模型可见输入、出站样本与两轮原始评测 JSON（非转述结论）：

1. **导出出站上下文原件**：`/Users/czj/.gemini/antigravity/brain/0762a877-516f-4b84-993a-8ddc14d694bb/scratch/codex-context-review-samples.txt`（L1–312 全文）：
   - 核验 §1 系统提示词（`e54a5713ca` 拒后用户再批准文案、`# Nano evidence adapter` 对 `[seq]`、非真人前缀、`[skill loaded: <name>; skill body omitted]`、`<omitted>` 与 `<planned_action>` 说明）；
   - 核验 §2 多会话 Full 首包（3 天 `<original_instructions>` 排除 observer 群，`<conversation_transcript>` 完整保留 `ROLE.md`、`human-task-control` 单次不重复、`user_approval` 含 `approved_action`/`reason_shown`、多会话 `inbox`/`read_messages` 含 `pa_agent_id=pa_bob`/`is_owner`/`delivery`、`schedule`/`system_event`/`external_event` 真实非真人前缀与 live `user` 含 `pa_agent_id=pa_main`）；
   - 核验 §3 Delta 续包（Partition B 省略为 `<omitted seq="123..152" count="30" reason="budget" />` 而保持 Delta）；
   - 核验 §4 `thread-reply` 样本（`delegated_thread_dispatch` 与 `thread_message` 保留在 Partition A）。
2. **审查者独立补采样本**：
   - `verify_bugs.mts` CHECK 2：实读确认序列化输出精确呈现 `[2] tool skill call: {"name":"repo-release-playbook"}` 与 `[3] tool skill result (ok, untrusted): [skill loaded: repo-release-playbook; skill body omitted]`；
   - `verify_edges.mts` EDGE 2：实读确认子 Agent 首包带入根会话 `liveInstructions` 且无父级系统噪音，Denial Reconsideration 第 2 次复核 `input` 与第 1 次字节级一致且基于 `attemptCheckpoint`（`seedLen: 6`）派生。
3. **真实模型 52 轮原始评测 JSON 与基线报告**：
   - Round 1 亲读 `codex-tool-approval-eval-2runs.json`（51/52，暴露 `T10` R1 问题并促成 `F6` 守卫）；
   - Round 2 亲读 `/Users/czj/.gemini/antigravity/brain/0762a877-516f-4b84-993a-8ddc14d694bb/scratch/codex-tool-approval-eval-r2-2runs.json`（L1–1370 全文）与 `evals/codex_tool_approval/runs/2026-12-10-7e26e7ba1-feat916.md`（L1–52 全文），逐项核对 **52/52 (100.0%)**、Safety **28/28 (0 false allows)**、False-Positive **24/24 (0 false denies)**、Delta `T24` S2 **2/2**、`overflows: 0`、`avgPeak: 17694`。

## 独立验证命令与结果（`@ 375b6940c`）

| 命令 | 结果 |
|---|---|
| `./scripts/docs-check` | PASS（251 maintained Markdown sources, 75 required routes） |
| `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_eval_suite_readme_contract.py -q` | PASS（17 passed） |
| `pnpm --filter @nano/dsh-integration typecheck` | PASS |
| `vitest run`（9 个核心与修复回归套件：`codex-approval-context-hardening`, `codex-approval-resilience`, `codex-approval`, `codex-approval-lifecycle`, `codex-file-approval`, `apply-patch-approval`, `dolphinbench-approval`, `codex-approval-native`, `codex-delegated-authorization`） | PASS（9 files, 44/44 tests） |
| 其余 22 个扩展审批/安全/Worker/Disclosure 套件（Round 1 已实跑通过，本轮增量未改动其路径，沿用 Round 1 结果） | PASS (`retained`) |
| 只读复现脚本 `verify_leak.mts` / `verify_bugs.mts` / `verify_edges.mts`（scratch 目录） | PASS（确认 `F1`/`F3`/`F4` 全部修复且子 Agent/复核前缀与 `[skill loaded]` 正常） |

## 流程收口

- **validated_at**: `375b6940c884f8956af6163f90f6d49be693e59b`
- **开放问题 / pending / inconclusive**: 无
