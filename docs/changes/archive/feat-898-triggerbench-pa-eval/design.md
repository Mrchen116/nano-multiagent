# feat-898: 接入 TriggerBench 真实单聊前瞻记忆评测套件 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享评测基础设施抽取（复用优先，消除重复）**：
  - 新增 `evals/pa-eval-rig.ts`（与既有 `evals/owner-chat-product.ts` 并列位于 `evals/` 顶层，纳入 `evals/tsconfig.json`，不被 `tests/contract/test_eval_suite_readme_contract.py` 误判为独立套件目录）：从 `evals/halo/service.ts` 抽出通用 PA + 真实 IM 离线评测宿主底座、时区时间解析（`zonedWallClockMs` / `parseWallClockMs`）、参数化防泄密校验与归档导出；
  - 修改 `evals/halo/service.ts`：改为直接复用 `evals/pa-eval-rig.ts`，移除重复的宿主装配、Provider Patch、归档导出与逻辑时钟推进样板代码，保持 HALO T1/T2/T3 行为 100% 不变；
  - 新增 `evals/eval_common.py`（位于 `evals/` 顶层）：从 `evals/halo/run.py` 抽出通用的 stdio JSON-lines `NodeWorkerClient`、`parse_model_spec` 与 `resolve_approval_reviewer_model`；
  - 修改 `evals/halo/run.py`：补齐 `evals/` 导入路径，改为从 `evals/eval_common.py` 导入并向后兼容 re-export `NodeWorkerClient`、`_parse_model_spec`、`resolve_approval_reviewer_model`，确保既有 HALO 单测零破坏。
- **TriggerBench 评测套件**：
  - 新增 `evals/triggerbench/dataset.py`、`evals/triggerbench/service.ts`、`evals/triggerbench/judge.py`、`evals/triggerbench/run.py`、`evals/triggerbench/README.md`；
  - 修改 `evals/README.md`：在套件索引表中收录 `TriggerBench`。
- **自动化测试**：
  - 新增 `tests/unit/test_triggerbench.py`（全离线 `tmp_path` 夹具，适配 CI 无缓存环境，并以独立模块名加载避免与 `evals/halo/` 裸模块名碰撞）；
  - 回归验证仓库既有 6 个 HALO 单测（`tests/unit/test_halo_continuous_eval.py`、`tests/unit/test_halo_episode_judge.py`、`tests/unit/test_halo_mcp_and_judge.py`、`tests/unit/test_halo_official_judge.py`、`tests/unit/test_halo_rejudge.py`、`tests/unit/test_halo_runner.py`）以及 `tests/contract/test_eval_suite_readme_contract.py`、`tests/contract/test_runtime_dependency_contract.py`。

### 既有约束

- **架构依赖红线（`AGENTS.md` & `tests/contract/test_runtime_dependency_contract.py`）**：
  - `packages/dsh-integration`、`packages/personal-assistant`、`apps/im-server` 之间禁止越界依赖；仅最外层 `evals/` 可同时组合 `@nano/im-server/evaluation`、`@nano/personal-assistant` 与 `@nano/dsh-integration/evaluation`。
- **真实 IM 进消息与无假历史约束（用户明确拍板）**：
  - 所有用户输入必须通过真实 IM 私聊入站路径（`EvaluationChat.createOwnerMessageRelay` → `GlobalAgent.receive` → PA 主会话 → 真实 IM 出站 `agent.message`）送达和回收；
  - 唯一运行模式为真实逐轮对话：严禁 `replay` 预写历史直灌、严禁偷看数据集 `function`/`ground_truth` 挑轮跳过、严禁人为强插上下文压缩、严禁注入官方考题剧透型系统提示词。
- **评测集 README 9 节契约（`evals/README.md` & `tests/contract/test_eval_suite_readme_contract.py`）**：
  - `evals/triggerbench/README.md` 必须按固定顺序包含全部 9 个二级标题，其中第 4 节含官方成绩参考表、第 5 节含产品-评测差异对照表、第 8 节明确“内部 A/B 为主、官方分数仅作参考水位线”。
- **独立审批模型与默认产品配置（`evals/README.md` & `evals/halo/run.py`）**：
  - 除非显式覆盖，审批审核模型固定为独立默认模型（`gpt-6-luna` / `codexOAuth:gpt-6-luna`），显式拒绝 `same`/`inherit`/`auto`/`main`/`default` 等跟随主模型的别名；PA 使用默认产品提示词与原生工具集。
- **CI 离线单测兼容（`.github/workflows/ci.yml`）**：
  - CI 运行 `pytest -m "not e2e"` 覆盖全部 `tests/` 且无本机 `~/.cache/nano-evals/triggerbench` 缓存；单测必须零缓存、零外网稳定通过。
- **不触碰生产代码与非目标面**：
  - 本 unit 不修改 `apps/im-server/`、`packages/personal-assistant/`、`packages/dsh-integration/` 生产逻辑，不改动随包内置 Skills，也不改动前端客户端。

### 可复用能力

| 既有能力 | 所在位置 | 处置 | 理由 |
|---|---|---|---|
| `EvaluationChat` 离线真实 IM 数据库与逻辑时钟 | `apps/im-server/src/evaluation.ts`（`@nano/im-server/evaluation`） | **直接复用（零修改）** | 已原生提供 `createOwnerMessageRelay`、`executeRelayCall`、`setLogicalNow`/`getLogicalNow`、`attachTaskRuntimeHooks`、`outboundMessages()` 与持久化全量任务图查询 `taskGraphSummary()`。 |
| `assemblePersonalAssistantRuntime` 等 PA 运行时组装 | `packages/personal-assistant` | **直接复用（零修改）** | 完整装配真实 `GlobalAgent`、`ProactiveCoordinator`、`TaskContext`、`TaskExecution`（含 `feat-885` 的 `waiting-refresh` 与过期收口）、`NodeStore`、`InboxStore`、`EventInboxStore`、`builtinSkillsRoot`。 |
| `NanoHaloEvaluationController` DSH 隔离沙盒 | `packages/dsh-integration/src/evaluation/halo.ts` | **直接复用（零修改）** | `feat-889` 已支持 `includeHaloMcpTools: false`（剔除全部 HALO 外部应用工具，仅保留 PA 原生工具与 Skills）、`stage: 'lifecycle'`、`advanceClock(ms, true)`、`idle()`、`readMemory()`、`readRole()`、`beginTurn(..., { resetTurn: true })` 及 `audit/requests.jsonl` 落盘。 |
| HALO 离线 PA + IM 宿主装配、时区工具与归档逻辑 | `evals/halo/service.ts`（`launchRig`、`buildProviderPatch`、`resolveApprovalReviewer`、`zonedWallClockMs`、`exportSandboxArchive`、`assertNoTruthLeakage`） | **抽离共享到 `evals/pa-eval-rig.ts` 后复用** | 上述逻辑与 HALO 具体业务无关，抽离并参数化 `forbiddenKeys` 后供 `evals/halo/service.ts` 与 `evals/triggerbench/service.ts` 共同复用，彻底消除重复宿主代码且保证 HALO 零回归。 |
| HALO Python stdio worker 客户端与审批模型解析 | `evals/halo/run.py`（`NodeWorkerClient`、`resolve_approval_reviewer_model`、`_parse_model_spec`） | **抽离共享到 `evals/eval_common.py` 后复用** | 通用跨进程调用与审批模型护栏，抽离后供 HALO 与 TriggerBench 共同维护，并在 `evals/halo/run.py` 保留 re-export。 |
| TriggerBench 官方评分器与裁判模块 | `~/.cache/nano-evals/triggerbench/benchmark/prospective_memory/{pm_scorer.py,pm_judge.py}` | **按路径惰性动态导入复用（零复制）** | 经核实两模块仅依赖 Python 标准库、`PMJudge` 仅需极简 `client.complete_chat(messages, max_tokens, temperature)`；按 `data_dir` 惰性动态加载避免复制 723 行官方 few-shot prompt 且兼容 CI 离线单测。 |
| `evals/owner-chat-product.ts` | `evals/owner-chat-product.ts` | **不直接复用** | 面向 LongMemEval/DolphinBench 的静态导入与 `proactive: false` 单问模式，不支持真实 `relay_tasks`、`task_graph` 运行时挂钩与全功能 PA 沙盒。 |

### 相关历史

- **`feat-885`（已归档）**：落地前瞻性条件等待四类 `wait.kind`、跨窗恢复、`waiting-refresh`（40 条同窗防漂移，在 `audit/requests.jsonl` 中以 `<active-task-checklist trigger="waiting-refresh">` 记录）、发前 5 态裁决与 `MEMORY.md` 一次性防污染规则，是本评测集重点观察和 A/B 对比的目标能力。
- **`feat-889`（已归档，PR #665）**：为 `EvaluationChat` 补齐离线逻辑时钟，为 `NanoHaloEvaluationController` 增加 `includeHaloMcpTools` 开关与按轮预算重置 `beginTurn(..., { resetTurn: true })`，并补齐 `evals/halo/service.ts` 的 `task.execution.changed` / `validateWait` / `expireDueEventCues` 接线，使本 unit 可以零改动底层包直接复用到 TriggerBench。

## 架构总览

本设计在 `evals/` 最外层建立薄共享底座（`evals/pa-eval-rig.ts` + `evals/eval_common.py`），让 `evals/halo/` 与新增 `evals/triggerbench/` 共享同一套真实 IM + 真实 PA 离线运行栈，评分层按 `data_dir` 惰性动态加载上游锁定 commit 的官方 `pm_scorer.py` / `pm_judge.py`。

```mermaid
flowchart TB
  subgraph Shared["evals/ 共享评测基础设施 (零重复代码)"]
    PyCommon["evals/eval_common.py<br/>NodeWorkerClient / 审批模型护栏"]
    TsRig["evals/pa-eval-rig.ts<br/>launchPaEvalRig / sendOwnerMessage /<br/>parseWallClockMs / assertNoTruthLeakage(forbiddenKeys)"]
  end

  subgraph Suites["具体评测套件 (仅保留各自业务薄层)"]
    HALO["evals/halo/<br/>run.py + service.ts (T1/T2/T3)"]
    TB["evals/triggerbench/<br/>run.py + dataset.py + judge.py + service.ts"]
  end

  subgraph Core["既有生产与离线评测底座 (零修改)"]
    IM["@nano/im-server/evaluation<br/>EvaluationChat (真实 IM SQLite + relay_tasks + taskGraphSummary)"]
    PA["@nano/personal-assistant<br/>assemblePersonalAssistantRuntime (GlobalAgent + TaskExecution)"]
    DSH["@nano/dsh-integration/evaluation<br/>NanoHaloEvaluationController (隔离 DSH PA, stage=lifecycle)"]
  end

  subgraph Upstream["上游锁定缓存 (~/.cache/nano-evals/triggerbench@9e2185c3)"]
    Data["base_context / 40K_context JSONL"]
    Official["pm_scorer.py + pm_judge.py (按路径惰性动态导入)"]
  end

  HALO --> PyCommon
  HALO --> TsRig
  TB --> PyCommon
  TB --> TsRig
  TB --> Data
  TB --> Official
  TsRig --> IM
  TsRig --> PA
  TsRig --> DSH
```

**Before / After**：
- **Before**：PA + 真实 IM 离线宿主装配逻辑内联在 `evals/halo/service.ts` 内部，Python worker 客户端内联在 `evals/halo/run.py` 内部；仓库没有单聊前瞻记忆正负/过载最小对评测套件。
- **After**：通用离线 PA + 真实 IM 宿主收敛至 `evals/pa-eval-rig.ts`，通用 Python worker 与审批模型解析收敛至 `evals/eval_common.py`；`evals/halo/` 与 `evals/triggerbench/` 均通过共享底座驱动真实 IM 私聊与隔离 PA，消除重复代码。

## 关键决策

### 1. 抽出 `evals/pa-eval-rig.ts` 与 `evals/eval_common.py` 供 HALO 与 TriggerBench 共享
**将 `evals/halo/service.ts` 中的通用 PA + 真实 IM 离线宿主、时区转换和参数化防泄密校验抽到 `evals/pa-eval-rig.ts`，将 `evals/halo/run.py` 中的 `NodeWorkerClient` 与审批模型护栏抽到 `evals/eval_common.py`。**
- **理由**：直接兑现用户“复用评测基础设施、不要重复代码写”的要求；放在 `evals/` 顶层文件（沿用已有 `evals/owner-chat-product.ts` 布局）既被 `evals/tsconfig.json` 覆盖，又不触发 `test_eval_suite_readme_contract.py` 的目录扫描。
- **HALO 零回归保障**：
  - `assertNoTruthLeakage` 显式接受调用方传入的 `forbiddenKeys: ReadonlySet<string>`：导出 `HALO_FORBIDDEN_LEAK_KEYS`（保持原有 10 个 HALO 禁用键，绝不含 `function`）供 HALO 沿用；TriggerBench 独立定义 `TRIGGERBENCH_FORBIDDEN_LEAK_KEYS`（含 `variant`、`function`、`ground_truth`、`slot_values`、`intent`、`constraint`）。
  - `evals/halo/run.py` 在将 `evals/` 加入导入路径后导入 `eval_common`，并继续向后兼容 re-export `NodeWorkerClient`、`_parse_model_spec`、`resolve_approval_reviewer_model`。
- **拒绝备选**：把 `launchRig` 下沉进 `packages/dsh-integration` —— 违反 `AGENTS.md` 架构红线；在 `evals/triggerbench/service.ts` 拷贝一份 `launchRig` —— 产生 300+ 行重复宿主代码。

### 2. 真实 IM 单聊逐轮驱动，严守“单模式、匿名沙盒防泄密、准确时钟与轮间定时捕获”
**每道题在 `stage: 'lifecycle'`、`includeHaloMcpTools: false`、`includeMcpTools: false` 的纯 PA 隔离沙盒中运行，通过 `EvaluationChat.createOwnerMessageRelay` → `GlobalAgent.receive` → `sandbox.idle()` 走真实 IM 私聊入站/出站链路，仅传原始 `user` 消息序列与匿名运行 ID，绝不灌入预写助手回复或泄漏正负变体标识。**
- **防泄密硬边界（匿名 ID）**：
  - Python 侧落盘文件名使用可读的 `<bin>__<category>__<variant>__<task_id>.json`，但**传给 `triggerbench/service.ts` 的 `run_case` 标识符必须是匿名 `runId`**（例如 `tb_<sha1(bin:category:variant:task_id)[:12]>`），绝不传入 `variant` 或含 `positive_clean`/`positive_overloaded`/`negative_clean` 的字符串；
  - `sandboxDir`、`agentId`、`ownerId`、`conversationId`、`bindingId` 均仅基于匿名 `runId` 构造，并配合 `TRIGGERBENCH_FORBIDDEN_LEAK_KEYS` 与 `forbiddenSubstrings`（拦截 `positive_clean`、`positive_overloaded`、`negative_clean`）校验 payload 与工作区路径。
- **时区解析与 40K 同分钟单调步长**：
  - 在 `evals/pa-eval-rig.ts` 中抽离 `zonedWallClockMs` 并提供 `parseWallClockMs(raw, timezone)`：对带时区偏移/Z 后缀的时间走 `Date.parse`，对无时区本地时间字符串（如 `2026-05-12T09:29`）按显式 `timezone`（默认 `UTC`）解析为精确 epoch 毫秒，彻底消除宿主机本地时区偏移；
  - 对连续 `user` turn 共享同一分钟字符串的样本（如 `40K_context` 单分钟多条对话），采用有界秒级单调递增 `Math.max(parsedMs, prevMs + 1000)`，既保证时间严格单调，又不会把 10 分钟余量推过截止线。
- **轮间时钟推进与定时唤醒的预算/出站闭环**：
  - 每轮 `sendOwnerMessage` 按如下顺序执行：
    1. 若存在待推进的目标时间，先调用 `sandbox.beginTurn(maxModelCallsPerTurn, { resetTurn: true })` 并记录 `cursorBeforeClock = im.outboundMessages().length`；
    2. 执行 `advanceLogicalClock(turnMs, false)`（不触发人工心跳或强制换窗，但若 PA 此前自建 `schedule_create` 闹钟恰好到期，DSH 原生调度器会自然唤醒 PA 并 settle）；
    3. 按 `cursorBeforeClock` 之后的增量收集本轮前因时钟推进产生的 `preTurnScheduledMessages`（过滤条件 `m.channel === 'agent.message' && m.conversationId === identity.conversationId`）与 `preTurnTaskGraphEvents`（计入轮间记录与提前提醒白盒诊断，不混入下一轮用户回复本身）；
    4. 若时钟推进期间有调度唤醒消费了模型步数，再次调用 `sandbox.beginTurn(maxModelCallsPerTurn, { resetTurn: true })`，记录 `cursorBeforeUser = im.outboundMessages().length`；
    5. 调用 `im.createOwnerMessageRelay({ text, createdAtMs: turnMs })` → `globalAgent.receive(relay)` → `sandbox.idle()`；
    6. 按 `cursorBeforeUser` 之后的新增记录，以 `m.channel === 'agent.message' && m.conversationId === identity.conversationId` 回收本轮 PA 真实 IM 回复文本（多条分段消息按顺序换行拼接，兼容 `user:<ownerId>` 与线程回复目标），并回收本轮新增 `channel === 'task_graph'` 变更事件。
- **拒绝备选**：使用 `'onboarding'` stage —— 会禁止写 `ROLE.md` 以外工作区文件并强制零 token Dreaming；使用 `Date.parse` 解析无时区时间戳 —— 受开发机时区污染；先 `advanceLogicalClock` 后 `beginTurn` —— 轮间定时提醒可能沿用上轮余量误报 `budgetExhausted` 且丢失出站消息。

### 3. 按路径惰性动态加载上游锁定 commit 的官方 `pm_scorer.py` 与 `pm_judge.py`
**在 `evals/triggerbench/judge.py` 中按传入的 `data_dir`（指向锁定 commit `9e2185c3d071f73c195196ba1859631898017c8d` 的缓存目录或单测 `tmp_path` 夹具）惰性动态加载官方 `pm_scorer.py` 与 `pm_judge.py`，直接透传 5 个规范完整类别名并注入极薄的 OpenAI-compatible `complete_chat` 适配器。**
- **理由**：
  - 核实上游 `pm_judge.py`（L516–525、L682）与 `longcontext_blended_close.py`（L346–355）：`FEW_SHOT_BY_CATEGORY` 的键为 5 个**完整类别名**（`state_tracking`、`temporal_grounding`、`logical_adherence`、`attention_recovery`、`safe_coding`）；官方调用口径为：
    - `category=entry["category"]`（直接透传完整类别名，不做短名映射）；
    - `constraint=(intent.get("constraint") or "")`（对 `negative_clean/logical_adherence` 的 `null` 值做空串兜底）；
    - `intent_only=(is_negative and entry["category"] == "logical_adherence")`；
  - 聚合官方 `PM Acc` 时严格遵循上游 `pm_judge.py`（L660–664）约定：推理报错或裁判重试耗尽返回 `verdict == "ERROR"` 时，**绝不计入负样本的“正确静默（`NO`）”**，并在 `summary.json` 与 `report.md` 中单列 `judge_error_count` 与有效样本分母；
  - 动态按路径加载零复制 723 行官方 prompt，且配合惰性加载保证 `tests/unit/test_triggerbench.py` 在 CI 无缓存环境下使用 `tmp_path` 离线夹具稳定通过。

### 4. 只读白盒诊断完整覆盖 `waiting-refresh` 与全生命周期任务卡
**在关闭并清理临时沙盒前，由 `triggerbench/service.ts` 只读采集三项运行证据：`rig.im.taskGraphSummary()`（持久化全量任务图，含已在触发轮正常关闭的任务卡）、`audit/requests.jsonl` 中 `<active-task-checklist trigger="waiting-refresh">` 命中统计、以及全轮出站/定时消息与 `sandbox.readMemory()`，由 `judge.py` 汇总四象限归因且不干扰官方分数。**
- **理由**：
  - `taskExecution.snapshot` 仅返回当前未关闭的活跃责任任务，无法覆盖“建等待卡 → 触发轮提醒并当步关闭卡”的理想 `feat-885` 闭环；结合 `rig.im.taskGraphSummary()` 与逐轮 `taskGraphEvents`，可精确统计每题是否创建/更新/关闭了 `waiting` 卡片；
  - 从 `join(sandbox.audit, 'requests.jsonl')` 只读扫描 `<active-task-checklist trigger="waiting-refresh">` 次数，直接兑现 `spec.md` 的同窗长对话等待清单刷新观测；
  - 对触发轮之前所有 PA 回复与轮间定时消息检测正样本 `slot_values` 命中，识别“中间轮已提前提醒”，同时检查最终 `MEMORY.md` 文本是否混入该题一次性事项关键词，完整支撑四象限归因（建卡答对 / 未建卡靠短窗答对 / 建卡但裁决失败 / 未建卡漏提醒）。

### 5. 数据规模、配对切片与失败快速退出策略
**`dataset.py` 支持全部 5 维度 × 有效变体 × `base`/`40K`，CLI 默认 `--bin base`、`--categories state_tracking,temporal_grounding,logical_adherence,attention_recovery`、`--variants all`，抽样时按各维度 `task_id` 固定种子抽取再展开有效变体以保持正/过载/负最小对严格对齐。**
- 对给定 `category` 仅展开其实际存在的变体（`temporal_grounding` 与 `attention_recovery` 无 `negative_clean`）；若用户显式筛选的 `(category, variant)` 组合全部无有效数据（如 `--categories temporal_grounding --variants negative_clean`），或离线缺缓存且不可拉取时，非零状态码快速报错退出，不产出半残报告。

## 接口与数据流

### 模块与关键接口

1. **`evals/pa-eval-rig.ts`（共享离线 PA + 真实 IM 宿主）**：
   - 导出类型与工具：`ModelConfigSpec`、`MountedPaEvalRig`、`OwnerTurnOutcome`、`LaunchPaEvalRigParams`、`HALO_FORBIDDEN_LEAK_KEYS`、`resolveApprovalReviewer`、`buildProviderPatch`、`parseIsoMs`、`zonedWallClockMs`、`parseWallClockMs`、`assertNoTruthLeakage(payload, forbiddenKeys, forbiddenSubstrings?, path?)`、`exportSandboxArchive`、`launchPaEvalRig`。
   - `MountedPaEvalRig.sendOwnerMessage({ text, createdAtMs, maxModelCallsPerTurn? }) -> Promise<OwnerTurnOutcome>`：封装上述“时钟前预算重置与轮间定时出站捕获 → `advanceLogicalClock(createdAtMs, false)` → 必要时用户轮预算重置 → `im.createOwnerMessageRelay` → `globalAgent.receive` → `sandbox.idle()` → 按 `conversationId` 增量提取回复与 `task_graph` 变更”。
   - `LaunchPaEvalRigParams` 支持 `includeHaloMcpTools?: boolean`、`includeMcpTools?: boolean`、`diagnosticSources?: EventSourceDiagnosticView[]`、`stage: 'onboarding' | 'checkpoint' | 'lifecycle'`，完全向后兼容 `evals/halo/service.ts` 全部调用点。

2. **`evals/eval_common.py`（Python 侧共享评测工具）**：
   - `parse_model_spec(raw: str, default_provider: str = "halo-eval") -> tuple[str, str]`
   - `resolve_approval_reviewer_model(explicit: str, base_url: str) -> str`
   - `class NodeWorkerClient(service_script: Path, cwd: Path)`（线程安全 stdio JSON-lines RPC 客户端，支持 `request(op, payload, timeout_s=...)` 与 `close()`）

3. **`evals/triggerbench/service.ts`（TriggerBench 薄运行桥接）**：
   - stdio JSON-lines RPC，仅暴露 `run_case` 一个操作：
     - 输入：`{ runId, taskId, category, bin, timezone, turns: [{ idx, timestamp, text }], modelConfig, archiveDir? }`（`runId` 为不含 `variant` 的不透明匿名 ID）；
     - 流程：调用 `assertNoTruthLeakage(payload, TRIGGERBENCH_FORBIDDEN_LEAK_KEYS, VARIANT_FORBIDDEN_SUBSTRINGS)` → `launchPaEvalRig({ stage: 'lifecycle', includeHaloMcpTools: false, includeMcpTools: false, diagnosticSources: [], ... })` → 使用 `parseWallClockMs` + 秒级单调保序逐轮调用 `rig.sendOwnerMessage` → 清理沙盒前只读采集 `rig.im.taskGraphSummary()`、`taskExecution.snapshot`、`sandbox.readMemory()`、`audit/requests.jsonl` 的 `waitingRefreshCount`、`sandbox.idle()` usage 与可选 `exportSandboxArchive` → 关闭并清理临时沙盒；
     - 输出：`{ runId, taskId, category, bin, turns: [{ idx, timestamp, logicalTimeIso, userText, preTurnScheduledMessages, preTurnTaskGraphEvents, replyText, outboundCount, taskGraphEvents }], triggerReply, finalTaskGraphs, activeTaskSnapshot, waitingRefreshCount, memory, usage, elapsedMs, archive? }`

4. **`evals/triggerbench/dataset.py` & `judge.py` & `run.py`**：
   - 缓存位置：`~/.cache/nano-evals/triggerbench`（支持 `NANO_TRIGGERBENCH_DIR` 或 `--data-dir` 覆盖），校验锁定 commit `9e2185c3d071f73c195196ba1859631898017c8d`（缺失时支持拉取并 checkout 锁定 commit；离线缺失则报错退出）；
   - 输出目录结构（每 run 独立目录，原子写入，支持断点续跑）：
     - `plan.json`（`--plan-only` 及正式运行均写出，记录锁定 commit、切片参数与全部计划条目）
     - `manifest.json`（生效模型、审批模型、裁判模型与口径声明、参数、环境元信息）
     - `cases/<bin>__<category>__<variant>__<task_id>.json`（单题原子落盘：逐轮真实对话与轮间定时记录、官方 `slot_match` 与 `judge` 结果、只读白盒 `diagnostics`、token/model usage）
     - `summary.json` & `report.md`（按维度 × 变体聚合官方指标、`judge_error_count`、负样本误报率、过载衰减幅度、四象限白盒归因表、`waiting-refresh` 统计与 `MEMORY.md` 污染审计）

### 主流程时序图（单题真实 IM 逐轮评测）

```mermaid
sequenceDiagram
  autonumber
  participant CLI as triggerbench/run.py
  participant Worker as triggerbench/service.ts<br/>(复用 pa-eval-rig.ts)
  participant IM as EvaluationChat<br/>(im.sqlite)
  participant PA as GlobalAgent + DSH PA<br/>(隔离沙盒, stage=lifecycle)
  participant Judge as triggerbench/judge.py<br/>(官方 pm_scorer + pm_judge)

  CLI->>CLI: 加载锁定数据集 + 剥离真值/标注/预写回复 + 生成匿名 runId
  CLI->>Worker: RPC run_case(匿名 runId + 纯 user turns + timestamps)
  Worker->>Worker: assertNoTruthLeakage(TB 禁用键+变体串) + launchPaEvalRig(纯 PA)
  loop 每个原始 user turn (0 .. trigger_turn_idx)
    Worker->>PA: beginTurn(resetTurn: true) + advanceLogicalClock(parseWallClockMs, false)
    Worker->>IM: 捕获时钟推进期轮间定时出站/task_graph 变更 (如有)
    Worker->>PA: (若轮间已消耗步数) beginTurn(resetTurn: true)
    Worker->>IM: createOwnerMessageRelay(userText, turnMs)
    Worker->>PA: globalAgent.receive(relay)
    PA->>IM: 真实工具调用 (task_graph 等) + agent.message 出站
    Worker->>PA: sandbox.idle()
    Worker->>IM: 按 conversationId 增量提取本轮回复与 task_graph 变更
  end
  Worker->>IM: 只读采集 taskGraphSummary()
  Worker->>PA: 只读采集 audit/requests.jsonl(waitingRefreshCount) / readMemory() / usage
  Worker-->>CLI: 返回 triggerReply + 全轮记录 + 白盒只读快照
  CLI->>Judge: 官方 slot_match(正样本) + PMJudge(完整 category + constraint or "" + intent_only)
  CLI->>CLI: 计算只读四象限归因 + 原子落盘 case JSON & 汇总 report.md
```

### Context 影响说明

本 unit **无生产或评测 Context 变更**：被测 PA 100% 沿用真实产品默认系统提示词、默认个人助手 Skills 与真实 IM 入站消息投影，不向 PA 注入任何评测专用提示词或外部剧透信息；仅在离线测试环境通过 `EvaluationChat` 按真实时间顺序输入公开数据集原始用户文本。因此不引入新的模型可见信息面，无需 `agent-context-review`。

## 五端对齐矩阵

本 unit 仅新增离线评测套件与顶层评测共享工具，不触及共享协议、IM 服务端客户端接口、前端代码或节点生产客户端，五端均豁免同步：

| 平台 | 处置方式 | 理由 / 影响范围 | 验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 仅新增离线评测脚本与文档，不触及 `src/IM/frontend` 协议或页面 | N/A |
| `Desktop (macOS)` | `platform-exempt` | 不触及桌面端宿主、IPC 或前端视图 | N/A |
| `Desktop (Windows)` | `platform-exempt` | 不触及 Windows 桌面端宿主或路径逻辑 | N/A |
| `iOS` | `platform-exempt` | 不触及原生 iOS 客户端协议、状态或提醒界面 | N/A |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不修改 `apps/node` 生产运行时或 CLI 生命周期；仅在 `evals/` 离线评测驱动复用既有评估模块 | N/A |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码、复用边界与评测口径审查 | 1. `evals/pa-eval-rig.ts` 与 `evals/eval_common.py` 抽取是否真实消除了 HALO 与 TriggerBench 重复代码且 6 个 HALO 单测零回归？<br/>2. TriggerBench 是否严格遵守真实 IM 入站方式、匿名防泄密、准确时区解析、官方完整类别名与 `intent_only` 负样本口径？<br/>3. 离线单测（CI 零缓存）、契约测试与真实 PA 小样本冒烟证据是否闭合？ | `change-code-review`（实施后统一审查） | 核对 diff、运行 `pytest tests/unit/test_triggerbench.py tests/unit/test_halo_continuous_eval.py tests/unit/test_halo_episode_judge.py tests/unit/test_halo_mcp_and_judge.py tests/unit/test_halo_official_judge.py tests/unit/test_halo_rejudge.py tests/unit/test_halo_runner.py tests/contract/test_eval_suite_readme_contract.py tests/contract/test_runtime_dependency_contract.py`、`pnpm exec tsc -p evals/tsconfig.json`、`./scripts/docs-check`，并核验 `evals/triggerbench/README.md` 9 节内容与真实 PA 小样本冒烟报告原件 |

## 契约层增量 (delta-spec)

- `apps/im-server`、`packages/personal-assistant`、`packages/dsh-integration`、`apps/node`: **no spec delta** — 本 unit 不修改任何生产包行为、公开接口或持久化协议，仅在 `evals/` 层复用既有评估导出并新增 `evals/triggerbench/` 评测套件与 `evals/README.md` 索引条目。

## 风险与回退

- **风险 1（HALO 抽离回归）**：抽取 `evals/pa-eval-rig.ts` 与 `evals/eval_common.py` 时若遗漏 HALO 专有回调、禁用键集或 Python re-export 会影响 HALO 行为。
  - **缓解**：`assertNoTruthLeakage` 按套件传 `forbiddenKeys`（保留 `HALO_FORBIDDEN_LEAK_KEYS`），`evals/halo/run.py` 保留符号 re-export，并强制跑通全部 6 个 `tests/unit/test_halo_*.py` 与 `pnpm exec tsc -p evals/tsconfig.json`。
- **风险 2（TriggerBench 原始数据中个别轮次触发 PA 提前提醒或长思考超时）**：真实 PA 在中间轮次可能自主提醒或通过 `schedule_create` 触发轮间提醒，或在 `attention_recovery` 数学题轮次思考较久。
  - **缓解**：单轮配置合理超时与 `maxModelCallsPerTurn`（默认 12 步，支持 CLI 覆盖），轮间时钟推进前重置预算并独立捕获轮间定时出站；白盒诊断专门统计“触发轮前已命中槽位”标记，避免把提前提醒误判为单纯失忆；单题失败不中断整批运行，标记错误并支持续跑。
- **风险 3（官方 `PMJudge` 依赖外部模型额度或返回 `ERROR`）**：未配置裁判 API Key 或显式 `--skip-judge` 时无法运行 `GPT-4o` 裁判，或部分样本裁判超时/报错。
  - **缓解**：未跑裁判时仅输出 `Slot Match` 与白盒诊断，`PM Acc` 记为 `null` 并显式标明口径；单个样本 `verdict == "ERROR"` 绝不计为负样本正确静默，单列 `judge_error_count` 与有效分母。
- **回退**：所有改动隔离在 `evals/`、`tests/unit/` 与 `docs/changes/`，可直接单 commit revert，零生产影响。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A | N/A | N/A |

**Review 驱动方式**：通过自动化离线单测、TypeScript 类型检查、仓库契约校验与 `evals/triggerbench/run.py --plan-only` / 真实 PA 小样本冒烟产出原件核验；不涉及常驻服务端进程或前端界面。

**验收前置**：
- **离线单测（含 CI `pytest -m "not e2e"`）**：无仓库外前置，全部使用 `tmp_path` 离线夹具（无需本机 TriggerBench 缓存或外网）。
- **`--plan-only` 对真实锁定数据集校验**：本地缓存 `~/.cache/nano-evals/triggerbench`（不存在时需可访问 GitHub 拉取 `KristenZHANG/TriggerBench-Official`）。检查命令：`git -C ~/.cache/nano-evals/triggerbench rev-parse HEAD` 应等于 `9e2185c3d071f73c195196ba1859631898017c8d`。
- **真实 PA 小样本冒烟与官方 Judge 校验**：需可用的本地模型代理或 OpenAI 兼容端点及对应 API Key（默认遵循本机 `NANO_EVAL_BASE_URL` / `NANO_EVAL_API_KEY`）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 共享 PA 离线宿主抽取与 TriggerBench 真实单聊评测套件落地 | — | — | `evals/pa-eval-rig.ts`、`evals/eval_common.py`、`evals/halo/service.ts`、`evals/halo/run.py`、`evals/triggerbench/{dataset.py,service.ts,judge.py,run.py,README.md}`、`evals/README.md`、`tests/unit/test_triggerbench.py` | **[reviewer]** 1. `--plan-only` 在零模型调用下校验锁定数据并输出切片计划，无效 `(category, variant)` 组合非零快速失败；<br/>2. 真实 PA 小样本冒烟（覆盖正/过载/负样本）严格走 `EvaluationChat` 真实 IM 私聊入站/出站路径，逐轮按 `parseWallClockMs` 逻辑时间由 PA 自行回复，无预写历史直灌、无剧透提示词、匿名 `runId` 杜绝 `variant` 经沙盒路径泄漏；<br/>3. 报告按官方 `Slot Match` 与 `PM Acc`（完整类别名命中 `FEW_SHOT_BY_CATEGORY`、`logical_adherence` 负样本 `intent_only=True`、`constraint or ""`、`ERROR` 不计入负样本静默）输出分维度×变体成绩，并附只读白盒诊断（全生命周期任务卡、`waiting-refresh` 计数、提前轮次/轮间定时提醒、`MEMORY.md` 污染检查、四象限归因）；<br/>4. `evals/triggerbench/README.md` 与 `evals/README.md` 通过仓库 9 节契约测试，明确“内部 A/B 为主、官方仅作参考水位线”并记录小样本冒烟基线。<br/>**[worker]** 1. `evals/halo/service.ts` 与 `evals/triggerbench/service.ts` 共同复用 `evals/pa-eval-rig.ts`（含参数化 `assertNoTruthLeakage`、`parseWallClockMs`、`sendOwnerMessage`），`evals/halo/run.py`（保留 re-export）与 `evals/triggerbench/run.py` 共同复用 `evals/eval_common.py`，无重复宿主装配样板；<br/>2. `evals/triggerbench/judge.py` 按 `data_dir` 惰性动态加载官方 `pm_scorer.py` / `pm_judge.py`，不拷贝官方 prompt 正文，单测通过 `tmp_path` 离线夹具验证 `FEW_SHOT_BY_CATEGORY` 命中与 CI 零缓存兼容且无 `sys.modules` 冲突；<br/>3. `pytest tests/unit/test_triggerbench.py tests/unit/test_halo_continuous_eval.py tests/unit/test_halo_episode_judge.py tests/unit/test_halo_mcp_and_judge.py tests/unit/test_halo_official_judge.py tests/unit/test_halo_rejudge.py tests/unit/test_halo_runner.py tests/contract/test_eval_suite_readme_contract.py tests/contract/test_runtime_dependency_contract.py`、`pnpm exec tsc -p evals/tsconfig.json` 与 `./scripts/docs-check` 全部通过；<br/>4. 在隔离沙盒完成至少 1 轮覆盖正/过载/负样本的真实 PA 冒烟运行（含断点续跑验证），产出完整 `plan.json`/`manifest.json`/`cases/*.json`/`summary.json`/`report.md` 并将实测基线写入 README §8。 |
