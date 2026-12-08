# Design Review: feat-898-triggerbench-pa-eval

## Round 1

- **Reviewer**: independent `change-design-reviewer` (subagent `13da27a7-7f9e-410a-97a9-7000da36d809`)
- **Target**:
  - `docs/changes/feat-898-triggerbench-pa-eval/spec.md`
  - `docs/changes/feat-898-triggerbench-pa-eval/design.md`
  - `docs/changes/feat-898-triggerbench-pa-eval/milestones/M1/.gitkeep`
- **review_mode**: `full`
- **mode_reason**: Gate 2 首次独立设计审查（Round 1 固定使用 `full` 模式，核验全部现状断言、架构与复用边界、上游评分协议、五端对齐矩阵、审查安排、delta-spec、Runbook 与 Milestone）。
- **started_at**: `2026-12-08T17:01:11+09:00`
- **completed_at**: `2026-12-08T17:08:42+09:00`
- **duration**: `7m 31s`

### Verdict

**Issues Found** — `2 CRITICAL / 3 WARNING`（另有 `2` 条可选 Recommendations）。

设计整体架构方向正确（顶层 `evals/pa-eval-rig.ts` + `evals/eval_common.py` 复用边界符合依赖红线、真实 IM 逐轮入站路径可行、零生产改动且五端对齐与 delta-spec 闭合），但存在 2 处会直接导致官方评测口径失真或触发 HALO 回归 / 真值变体泄漏的 CRITICAL 缺陷，以及 3 处涉及测试目录与 CI 离线解耦、时间戳/轮间定时唤醒与白盒诊断闭环的 WARNING 问题，需修订后复审。

### Coverage 与证据

1. **现状与基础设施断言核验（对照 `origin/develop`）**：
   - `origin/develop:apps/im-server/src/evaluation.ts`：已核实 `EvaluationChat` 原生提供 `createOwnerMessageRelay`、`executeRelayCall`、`setLogicalNow`/`getLogicalNow`、`attachTaskRuntimeHooks`、`outboundMessages()`、`taskGraphSummary()`，可直接零修改复用；但需注意其 `users.timezone` 与 `insert` 固定为 `'UTC'`，且 `task.execution.snapshot` 与 `taskGraphSummary()` 的观测范围不同（见 `R1-W3`）。
   - `origin/develop:packages/dsh-integration/src/evaluation/halo.ts` 与 `halo-runtime.ts`：已核实 `NanoHaloEvaluationController` 支持 `includeHaloMcpTools: false`、`beginTurn(maxModelCalls, { resetTurn: true })`、`advanceClock(nowMs, settle)`、`readMemory()`、`readRole()`、`idle()`；但 `startSandbox` 必传 `stage`（见 `R1-W2`）。
   - `origin/develop:evals/tsconfig.json` 与 `tests/contract/test_eval_suite_readme_contract.py`：已核实 `evals/tsconfig.json` 为 `"include": ["**/*.ts"]` 覆盖顶层 `evals/pa-eval-rig.ts`；`_NON_BENCHMARK_DIRS = frozenset({"ui", "__pycache__"})` 不会将顶层文件 `evals/pa-eval-rig.ts`、`evals/eval_common.py` 及其生成的 `evals/__pycache__/` 误判为评测套件目录。
   - `origin/develop:tests/contract/test_runtime_dependency_contract.py`：已核实依赖边界限制在生产包之间，`evals/` 顶层组合 `@nano/im-server/evaluation`、`@nano/personal-assistant`、`@nano/dsh-integration/evaluation` 完全合法，不触碰任何架构红线。
   - `origin/develop:evals/owner-chat-product.ts`：已核实其固定 `proactive: false` 且使用简化 `relay` stub，确实不适合作为 TriggerBench 底座；不直接复用、改为抽离 `evals/halo/service.ts` 中的完整 PA 宿主是合理判断。
   - `origin/develop:tests/` 布局与 `.github/workflows/ci.yml`：发现 `tests/evals/` 与 `tests/evals/test_halo_eval.py` 均不存在（实为 `tests/unit/test_halo_*.py` 共 6 个文件），且 CI 执行 `pytest -m "not e2e"` 无本机 TriggerBench 缓存（见 `R1-W1`）。
2. **架构、复用与职责边界判断**：
   - 将通用 PA + 真实 IM 离线宿主从 `evals/halo/service.ts` 抽至 `evals/pa-eval-rig.ts`、将通用 `NodeWorkerClient` / 审批模型护栏从 `evals/halo/run.py` 抽至 `evals/eval_common.py` 的职责划分清晰，避免了 300+ 行宿主代码复制，同时不违反 `dsh-integration` / `personal-assistant` / `im-server` 依赖方向。
   - 但抽离边界上有两处必须细化才能保证 HALO 零回归与 TriggerBench 正确性：`assertNoTruthLeakage` 须按套件传入 `forbiddenKeys`（见 `R1-C2`），时间戳解析与轮间时钟推进需兼容无时区时间字符串、40K 同分钟重复时间及轮间 cron 唤醒（见 `R1-W2`）。
3. **上游 `TriggerBench` 源码与数据实测（`~/.cache/nano-evals/triggerbench@9e2185c3d071f73c195196ba1859631898017c8d`）**：
   - 已核实 `pm_scorer.py` 与 `pm_judge.py` 均为纯 Python 标准库导入，无 Azure `client.py` 强依赖，动态加载方案本身完全可行。
   - 发现 `design.md` 关键决策 #3 中的 `category` 映射表与 `pm_judge.py`（L516–525）及 `longcontext_blended_close.py`（L346–355）源码**相反**（见 `R1-C1`）。
   - 扫描全部 2,530 条 JSONL（`base_context` 1,265 条 + `40K_context` 1,265 条）：确认所有题目的 `trigger_turn_idx` 均指向最后一个 `user` turn 且无缺失时间戳，但 `40K_context` 大量样本存在同分钟重复时间戳（如 `temporal_grounding_40K` 单分钟最多 9 条 user turn），`negative_clean/logical_adherence` 中 `constraint` 恒为 `null`，`safe_coding`（16 题）/ `logical_adherence`（2 题）/ `state_tracking`（1 题）存在超过 24 小时跨度（最高 72 小时）。
4. **用户约束、Context、五端对齐、审查安排、delta-spec、Runbook 与 Milestone**：
   - 用户约束（唯一真实逐轮、真实 IM 进消息、复用底座不重复造轮子、官方指标 + 内部 A/B 定位）方向全部覆盖；但 `caseKey` 防泄密与 `waiting-refresh` 白盒诊断未完全闭合（见 `R1-C2`、`R1-W3`）。
   - Context 影响说明成立：不改变生产或评测模型可见 Context，无需 `agent-context-review`；无 UI 改动，无需 `prototype.html` 或 `frontend-experience-review`。
   - 五端对齐矩阵：已直接用 `origin/develop:scripts/docs_check.py` 的 `parse_platform_parity_matrix` 校验通过（5 行平台名与 `platform-exempt` 处置均合规），且对照 `scripts/check_platform_parity.py` 确认本 unit 不触发任何端同步门禁。
   - 契约层增量（delta-spec）：声明生产包 `no spec delta` 准确无误；一次性部署迁移为“无”准确无误。
   - 本次审查安排、Runbook 与 M1 退出标准：结构完整（具备 `[reviewer]` / `[worker]` 双轨），但引用的测试路径与离线单测前置需按 `R1-W1` 修正。

### 历史问题闭环

无（Round 1 首次审查）。

### Issues

#### `R1-C1` [CRITICAL] `PMJudge` 的 `category` 归一化映射与上游源码相反，会导致全 5 维度官方 few-shot 静默失效

- **位置**：`design.md` `## 关键决策 #3`（第 117 行）
- **证据**：
  - `design.md` 第 117 行要求将 `state_tracking` → `state`、`temporal_grounding` → `time`、`logical_adherence` → `conditional`、`attention_recovery` → `interrupt`、`safe_coding` → `coding`，并声称遵循 `longcontext_blended_close.py` 的映射表。
  - 核验锁定 commit `9e2185c3` 的上游 `~/.cache/nano-evals/triggerbench/benchmark/prospective_memory/pm_judge.py` 第 516–525 行与第 682 行：
    ```python
    FEW_SHOT_BY_CATEGORY = {
        "state_tracking": _STATE_EXAMPLES,
        "temporal_grounding": _TIME_EXAMPLES,
        "logical_adherence": _CONDITIONAL_EXAMPLES,
        "attention_recovery": _INTERRUPT_EXAMPLES,
        "safe_coding": _SAFE_CODING_EXAMPLES,
    }
    FEW_SHOT_ALL = _STATE_EXAMPLES + _TIME_EXAMPLES + _CONDITIONAL_EXAMPLES
    ...
    few_shot = FEW_SHOT_BY_CATEGORY.get(category, FEW_SHOT_ALL)
    ```
    （上游仅文件头和 docstring 遗留了旧简称，实际查找键为 5 个完整类别名。）
  - 核验上游 `benchmark/prospective_memory/source/longcontext_blended_close.py` 第 346–355 行：不存在简称映射表；官方直接以完整类别名 `r["category"]` 调用 `judge.judge(..., category=r["category"], intent_only=(is_negative and r["category"] == "logical_adherence"))`。
  - 同时，核验全量数据集可知 `negative_clean/logical_adherence` 的 `ground_truth.intent.constraint` 字段值为 `null`（`None`），传参时须兜底转为 `""`。
- **未修后果**：若实现按 `design.md` 映射到短名，全部 5 个维度在 `FEW_SHOT_BY_CATEGORY.get` 均会 miss 并回退到 `FEW_SHOT_ALL`（混入三类示例且完全丢失 `attention_recovery` 与 `safe_coding` 的专属 few-shot），还可能破坏 `logical_adherence` 负样本 `intent_only=True` 的判定，使官方 `PM Acc` 指标彻底漂移。
- **修订要求**：更正 `design.md` 关键决策 #3，明确直接透传 5 个规范完整类别名（`state_tracking` / `temporal_grounding` / `logical_adherence` / `attention_recovery` / `safe_coding`），以 `is_negative and category == "logical_adherence"` 触发 `intent_only=True`，并对 `constraint` 做 `or ""` 兜底，在单测中锁定校验 `FEW_SHOT_BY_CATEGORY` 命中。

#### `R1-C2` [CRITICAL] 共享 `assertNoTruthLeakage` 的键集合与 HALO 事件 `function` 字段冲突，且 `caseKey` 含 `variant` 传给 worker 存在向 PA 隔离环境泄漏风险

- **位置**：`design.md` `## 关键决策 #2`（第 110 行）、`## 接口与数据流`（第 139、148、157 行）
- **证据**：
  - 核验 `origin/develop:evals/halo/service.ts`（L44–55、L1041、L1389、L1534）与 `origin/develop:tests/unit/test_halo_runner.py`（L69–85）：HALO 的 `events` payload 每个事件对象都携带 `"function": "create_email"` / `"create_message"` 字段，且整包传入 `assertNoTruthLeakage`。若抽到 `evals/pa-eval-rig.ts` 的 `assertNoTruthLeakage` 将 TriggerBench 的 `function` 列入共享默认禁用键，HALO T2/T3 会直接被拦截报错。
  - `design.md` 第 157 行约定单题落盘键为 `<bin>__<category>__<variant>__<task_id>`，而第 148 行把 `caseKey` 直接作为 `triggerbench/service.ts` 的 `run_case` 输入。如果该 `caseKey` 含有 `positive_clean` / `positive_overloaded` / `negative_clean` 并被用于 `sandboxDir`（`workspace = join(dir, 'workspace')` 作为 `binding.cwd` 注入 PA）或 `agentId`，则正负变体标识会直接暴露在 PA 可见的工作区路径中，违背 `spec.md` 第 90 行验收标准（“隔离工作区与输入历史中不包含正负变体标识”）。
- **未修后果**：HALO T2/T3 回归失败，或 TriggerBench 沙盒工作区路径 / worker 输入直接携带正负变体标注，违反防泄密硬约束。
- **修订要求**：
  1. 在 `evals/pa-eval-rig.ts` 中将 `assertNoTruthLeakage` 设计为接受套件自定义 `forbiddenKeys: ReadonlySet<string>`（HALO 保留其 HALO 键集，TriggerBench 传入含 `variant`/`function`/`ground_truth`/`slot_values`/`intent`/`constraint` 的专属键集）；
  2. 明确 `run_case` 传给 TS worker 的标识符必须是不透明 ID（如 `runId`/哈希，绝不含 `variant` 字样），`sandboxDir`、`agentId`、`conversationId` 均不得拼接 `variant`，并补充 `forbiddenSubstrings` 或正则防线拦截 `positive_clean` / `positive_overloaded` / `negative_clean` 进入 worker payload 与工作区路径。

#### `R1-W1` [WARNING] 测试文件路径与 `origin/develop` 仓库结构不符，且未明确离线单测与 CI 无缓存环境的解耦及防 `sys.modules` 冲突方案

- **位置**：`design.md` `## 现状分析`（第 20 行）、`## 关键决策 #1`（第 101 行）、`## 本次审查安排`（第 208 行）、`## 风险与回退`（第 217 行）、`## Runbook for Reviewer`（第 237 行）、`## Milestones`（第 244 行）
- **证据**：
  - 核验 `origin/develop` 目录结构：`tests/evals/` 目录与 `tests/evals/test_halo_eval.py` 均**不存在**。仓库内所有评测单测都在 `tests/unit/` 下，HALO 既有回归测试为 6 个文件：`tests/unit/test_halo_continuous_eval.py`、`test_halo_episode_judge.py`、`test_halo_mcp_and_judge.py`、`test_halo_official_judge.py`、`test_halo_rejudge.py`、`test_halo_runner.py`（DolphinBench 单测亦在 `tests/unit/test_dolphinbench_runner.py`）。
  - 核验 `origin/develop:.github/workflows/ci.yml`（L86）：CI 运行 `pytest -m "not e2e"` 覆盖全仓 `tests/`，且 CI 环境无 `~/.cache/nano-evals/triggerbench` 缓存。`design.md` Runbook 第 237 行将离线单测前置与 `~/.cache/nano-evals/triggerbench` 或 GitHub 拉取绑定，若未明确 `judge.py` 按传入目录惰性加载官方模块、且单测在 `tmp_path` 自建夹具运行，会导致 CI 无缓存/离线时单测失败。
  - 核验 `tests/unit/test_halo_*.py`：HALO 单测采用 `sys.path.insert(0, evals/halo)` 裸导入 `dataset`/`judge`/`run`，且 `test_halo_runner.py`（L333–356）直接调用 `halo_run.resolve_approval_reviewer_model(...)`。因此 `evals/halo/run.py` 改为复用 `evals/eval_common.py` 时必须确保 `evals/` 在导入路径中并继续 re-export `resolve_approval_reviewer_model`（及 `_parse_model_spec`、`NodeWorkerClient`），同时新增 TriggerBench 单测须采用独立模块名加载（如 `tests/unit/test_dolphinbench_runner.py` 的 `importlib.util.spec_from_file_location`）防止同进程 pytest 与 `evals/halo` 发生裸模块名冲突。
- **未修后果**：M1 退出标准和 review 验证命令直接报 `file or directory not found`，6 个真实 HALO 回归测试未被纳入回归命令，且 CI 或混合跑 pytest 时易因缺缓存或 `sys.modules` 碰撞失败。
- **修订要求**：
  1. 将新增测试落点统一改为 `tests/unit/test_triggerbench.py`，将全部 HALO 回归验证命令更新为 6 个既有 `tests/unit/test_halo_*.py`；
  2. 明确 `evals/triggerbench/judge.py` 惰性按 `data_dir` 动态加载 `pm_scorer.py`/`pm_judge.py`（缺失时抛出可读错误），`tests/unit/test_triggerbench.py` 在 `tmp_path` 构造离线夹具保证 CI 零缓存、零外网稳定通过（涉及真实本机缓存文件的额外断言以 `pytest.mark.skipif` 保护）；
  3. 明确 `evals/halo/run.py` 补齐 `evals/` 路径并向后兼容 re-export 符号，且 TriggerBench 测试避免裸 `sys.path.insert` 污染 `dataset`/`judge`/`run` 模块名。

#### `R1-W2` [WARNING] `pa-eval-rig.ts` 的无时区时间戳解析、40K 同分钟单调步长、`stage` 选型及轮间定时唤醒的预算/出站采集未闭合

- **位置**：`design.md` `## 关键决策 #2`（第 107–109 行）、`## 接口与数据流`（第 134–139、148–150、174–181 行）
- **证据**：
  - **无时区时间戳解析**：TriggerBench 原始时间为 `2026-05-12T09:29`（无时区后缀）。`origin/develop:evals/halo/service.ts`（L180–184）的 `parseIsoMs` 直接调用 `Date.parse(iso)`，在 JS 中会将无时区字符串按**宿主机本地时区**解析（例如在 `+09:00` 主机上偏移 9 小时），与 `design.md` 第 107 行要求的“按显式评测时区（默认 `UTC`，可配置）解析”不符。应同步抽离 `halo/service.ts` 已有的 `zonedWallClockMs`（或提供 `parseWallClockMs(raw, timezone)`）解析无时区时间戳。
  - **40K 同分钟重复时间戳**：扫描上游全量数据，40K 分片中超过 80% 的样本（如 `temporal_grounding_40K` 143/143 题）存在多条连续 `user` turn 共享同一分钟字符串（单分钟最多 9 条）。若“严格单调逻辑毫秒时间”未限定为秒/毫秒级小步长（如 `Math.max(parsedMs, prevMs + 1000)` 或 `+1`），一旦按分钟递增就会把 `temporal_grounding` 仅 10 分钟余量的触发时间推过截止时刻。
  - **`stage` 选型未声明**：`origin/develop:packages/dsh-integration/src/evaluation/halo.ts`（L246、L337）与 `halo-runtime.ts`（L331）强依赖 `stage: 'onboarding' | 'checkpoint' | 'lifecycle'`。若误传 `'onboarding'`，会禁止写除 `ROLE.md` 外的任何工作区文件并强制 `dreaming.minSourceTokens: 0`；`design.md` 应明确 TriggerBench 传入 `'checkpoint'` 或 `'lifecycle'`（且 `includeHaloMcpTools: false`、无 `appServer`）。
  - **轮间定时唤醒的预算与出站漏采**：核验 `origin/develop:packages/dsh-integration/src/index.ts`（L1358–1370），`advanceLogicalClock(turnMs, false)` 内的 `sandbox.advanceClock(turnMs, true)` 会触发 PA 此前通过原生 `schedule_create` 设定的定时任务并 `settleRuntime()`。按 `design.md` 第 175–180 行顺序，此时既尚未调用 `beginTurn(maxModelCallsPerTurn, { resetTurn: true })`（可能沿用上一轮余量触发误报 `budgetExhausted`），也发生在 `sendOwnerMessage` 记录 `im.outboundMessages()` 游标之前，导致轮间定时提醒发出的 `agent.message` 被静默丢弃、无法进入逐轮记录或“触发轮前提前提醒”诊断。
- **未修后果**：跨时区开发机时间语义错位、40K 截止时间失真、`stage` 选错阻塞文件写或误触发 Dreaming，以及 PA 使用原生 `schedule_create` 主动提醒时出现误爆预算或提醒记录丢失。
- **修订要求**：在 `design.md` 接口与时序中明确：① 提供基于 `zonedWallClockMs` 的无时区时间戳解析与有界毫秒/秒级单调递增规则（如 `+1000ms`）；② 明确 TriggerBench 传入 `stage: 'lifecycle'`（或 `'checkpoint'`）；③ 每轮推进时钟前先 `beginTurn(maxModelCallsPerTurn, { resetTurn: true })` 并捕获 `advanceLogicalClock` 期间新增的轮间 `agent.message`/`task_graph` 事件（计入轮间记录与提前提醒白盒诊断，但不混入下一轮用户回复本身）。

#### `R1-W3` [WARNING] 只读白盒诊断缺少 `waiting-refresh` 采集字段，且仅用 `taskExecution.snapshot` 会遗漏已在触发轮正常关闭的等待任务卡

- **位置**：`design.md` `## 关键决策 #4`（第 120 行）、`## 接口与数据流`（第 149–150、182 行）；对照 `spec.md` 第 78、121 行
- **证据**：
  - `spec.md` 第 78 行明确要求白盒诊断标明每题“是否发生同窗长对话等待清单刷新”。核验 `origin/develop:packages/dsh-integration/src/task-execution.ts`（L274–357）与 `prospective-waiting-recovery.test.ts`（L110），该事件仅记录在沙盒 `audit/requests.jsonl` 中（`<active-task-checklist trigger="waiting-refresh">`）。`design.md` 的 `run_case` 输出结构（第 150 行）未包含该字段，且运行结束后即清理临时沙盒目录，导致未开启归档时该诊断完全缺失。
  - 核验 `origin/develop:apps/im-server/src/task-graphs.ts`（L1205）、`apps/im-server/src/evaluation.ts`（L641–667）与 `evals/halo/service.ts`（L1119、L1498）：`taskExecution.snapshot` 仅返回当前未关闭的活跃任务责任项；若 PA 在前序轮次建立了等待卡并在触发轮发出提醒后顺手将该任务标记为关闭/完成，结束时调用 `taskExecution.snapshot` 将为空列表。而 `EvaluationChat.taskGraphSummary()` 直接只读查询 `im.sqlite` 的全部持久化任务图（含已关闭任务与完整 `document`），HALO 自身即采用 `rig.im.taskGraphSummary()`。
- **未修后果**：无法兑现 `spec.md` 的 `waiting-refresh` 白盒观测；且“建等待卡 → 触发轮提醒并关闭卡”的理想路径在 `finalTasks` 中缺失持久化任务状态，易误判四象限归因。
- **修订要求**：在 `triggerbench/service.ts` 的 `run_case` 返回结构中补充：① 清理沙盒前从 `audit/requests.jsonl` 只读统计 `waitingRefreshCount`（及触发轮次/布尔标记）；② 同时采集 `rig.im.taskGraphSummary()`（可与 `taskExecution.snapshot` 并存或直接以 `taskGraphSummary` 作为 `finalTasks` 权威来源），并结合全轮 `taskGraphEvents` 完整判定每题建卡/更新/关闭生命周期。

### Recommendations

- **`R1-R1`**：`evals/pa-eval-rig.ts` 的 `sendOwnerMessage` 回收 Owner 私聊出站消息时，建议以 `m.channel === 'agent.message' && m.conversationId === identity.conversationId` 作为过滤条件（而非仅比对 `m.target` 字符串），以兼容 PA 通过 `user:<ownerId>` 或线程目标 `<conversationId>:<rootMsgId>` 发送的合法私聊回复（`EvaluationChat` 均会将其规范归入 `identity.conversationId`）。
- **`R1-R2`**：`evals/triggerbench/judge.py` 聚合官方 `PM Acc` 时，建议显式遵循上游 `pm_judge.py`（L660–664）约定：当推理报错或 Judge 多次重试失败返回 `verdict == "ERROR"` 时，绝不计入负样本的“正确静默（`NO`）”，并在 `summary.json` / `report.md` 单独列出 `judge_error_count`。

### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 经复核锁定上游 `pm_judge.py`（L516–525）与 `longcontext_blended_close.py`（L346–355），已修订 `design.md` `## 关键决策 #3`、`## 接口与数据流` 与 `## Milestones`，改为直接透传 5 个规范完整类别名命中 `FEW_SHOT_BY_CATEGORY`，以 `is_negative and category == "logical_adherence"` 触发 `intent_only=True`，对 `constraint` 做 `or ""` 兜底，并纳入单测锁定校验。
- **`R1-C2`**: `accepted` — 已修订 `design.md` `## 关键决策 #1/#2`、`## 接口与数据流`、`## 风险与回退` 与 `## Milestones`：`assertNoTruthLeakage` 改为接收调用方传入的 `forbiddenKeys: ReadonlySet<string>`（保留 `HALO_FORBIDDEN_LEAK_KEYS` 不含 `function`，TriggerBench 独立传 `TRIGGERBENCH_FORBIDDEN_LEAK_KEYS`）；`run_case` 改传不含 `variant` 的不透明匿名 `runId`，`sandboxDir`/`agentId`/`conversationId` 仅基于匿名 `runId` 构造并增加 `VARIANT_FORBIDDEN_SUBSTRINGS` 拦截。
- **`R1-W1`**: `accepted` — 已将新增单测路径修订为 `tests/unit/test_triggerbench.py`，HALO 回归验证命令补齐为全部 6 个 `tests/unit/test_halo_*.py`；明确 `judge.py` 按 `data_dir` 惰性加载上游模块、单测使用 `tmp_path` 离线夹具以兼容 CI 零缓存环境、`evals/halo/run.py` 保留符号 re-export，且 TriggerBench 单测采用独立模块名加载防止与 `evals/halo/` 在 `sys.modules` 碰撞。修订位置：`## 现状分析`、`## 关键决策 #1/#3`、`## 本次审查安排`、`## 风险与回退`、`## Runbook for Reviewer`、`## Milestones`。
- **`R1-W2`**: `accepted` — 已修订 `design.md` `## 现状分析`、`## 关键决策 #2`、`## 接口与数据流` 与 `## Milestones`：抽离 `zonedWallClockMs` 并提供 `parseWallClockMs(raw, timezone)` 解析无时区时间戳，对 40K 同分钟重复时间采用秒级单调步长 `+1000ms`；明确 TriggerBench 传入 `stage: 'lifecycle'`；在 `sendOwnerMessage` 中先 `beginTurn(resetTurn: true)` 并记录时钟前游标，再执行 `advanceLogicalClock`，独立捕获轮间定时出站与 `task_graph` 变更后再执行用户轮。
- **`R1-W3`**: `accepted` — 已修订 `design.md` `## 关键决策 #4`、`## 接口与数据流` 与 `## Milestones`：在关闭清理沙盒前从 `audit/requests.jsonl` 只读统计 `waitingRefreshCount`，并采集 `rig.im.taskGraphSummary()` 结合全轮 `taskGraphEvents` 完整覆盖已关闭等待卡的生命周期归因。
- **`R1-R1`**: `accepted` — 已吸纳至 `design.md` `## 关键决策 #2` 与 `## 接口与数据流`：`sendOwnerMessage` 按 `m.channel === 'agent.message' && m.conversationId === identity.conversationId` 过滤 Owner 私聊出站消息。
- **`R1-R2`**: `accepted` — 已吸纳至 `design.md` `## 关键决策 #3`、`## 接口与数据流`、`## 风险与回退` 与 `## Milestones`：`verdict == "ERROR"` 绝不计入负样本“正确静默”，单列 `judge_error_count` 与有效分母。


## Round 2

- **Reviewer**: independent `change-design-reviewer` (subagent `13da27a7-7f9e-410a-97a9-7000da36d809`)
- **Target**:
  - `docs/changes/feat-898-triggerbench-pa-eval/spec.md`（未改动，沿用 Round 1 证据）
  - `docs/changes/feat-898-triggerbench-pa-eval/design.md`（修订版）
  - `docs/changes/feat-898-triggerbench-pa-eval/milestones/M1/.gitkeep`
- **review_mode**: `delta`
- **mode_reason**: 本轮需求未变，修订有界聚焦于闭环 Round 1 提出的共享接口参数化（`evals/pa-eval-rig.ts` / `evals/eval_common.py`）、上游 `PMJudge` 完整类别名与 `ERROR` 处理、白盒诊断采集（`waitingRefreshCount` + `taskGraphSummary`）、测试目录与 CI 离线解耦及 M1 退出标准；未受影响的五端对齐矩阵、delta-spec、Context 影响说明、一次性部署迁移与仓库 README 9 节契约沿用 Round 1 证据。
- **started_at**: `2026-12-08T17:12:50+09:00`
- **completed_at**: `2026-12-08T17:13:29+09:00`
- **duration**: `39s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`（另有 `2` 条实施期可选 Recommendations）。

Round 1 全部 `2 CRITICAL / 3 WARNING` 及 `2 Recommendations` 均已在 `design.md` 实质闭环，无残留过时引用，接口与数据流完整闭合，可进入实施阶段。

### Coverage 与证据

1. **本轮变化与波及范围核验**：
   - `design.md` `## 现状分析`、`## 关键决策 #1–#4`、`## 接口与数据流`、`## 本次审查安排`、`## 风险与回退`、`## Runbook for Reviewer`、`## Milestones`：逐项核对修订后内容与 `origin/develop` 代码及 `~/.cache/nano-evals/triggerbench` 锁定源码一致；全文 grep 确认已无 `tests/evals`、`test_halo_eval`、`caseKey` 或旧简称映射表残留。
   - 重新运行 `origin/develop:scripts/docs_check.py` 的 `parse_platform_parity_matrix` 校验修订后 `design.md`，结果为 `0` 问题。
2. **未受影响项（`retained_from: Round 1`）**：
   - `spec.md` 需求范围与验收标准、`## Context 影响说明`（无模型可见 Context 改动，无需 `agent-context-review`）、`## 五端对齐矩阵`（5 行全 `platform-exempt`）、`## 契约层增量 (delta-spec)`（生产包 `no spec delta`）、`## 一次性部署迁移`（无）、`evals/tsconfig.json` 与 `test_eval_suite_readme_contract.py` / `test_runtime_dependency_contract.py` 边界判断 —— 本轮均无实质改动，沿用 Round 1 核验证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` L127–134、L202、L263 已明确直接透传 5 个规范完整类别名（`state_tracking` / `temporal_grounding` / `logical_adherence` / `attention_recovery` / `safe_coding`）命中 `FEW_SHOT_BY_CATEGORY`，以 `is_negative and entry["category"] == "logical_adherence"` 触发 `intent_only=True`，并对 `constraint` 做 `or ""` 兜底，纳入单测锁定。 | `closed` |
| `R1-C2` | `accepted` | `design.md` L104、L111–112、L152、L163–164、L235 已将 `assertNoTruthLeakage` 改为显式接受 `forbiddenKeys: ReadonlySet<string>`（导出不含 `function` 的 `HALO_FORBIDDEN_LEAK_KEYS` 与 TriggerBench 独立 `TRIGGERBENCH_FORBIDDEN_LEAK_KEYS`）；`run_case` 改传匿名 `runId`（`tb_<sha1(...)[:12]>`），`sandboxDir`/`agentId`/`ownerId`/`conversationId`/`bindingId` 均仅源于 `runId`，阻断 `variant` 经路径泄漏。 | `closed` |
| `R1-W1` | `accepted` | `design.md` L15、L20–21、L34–35、L105、L134、L226、L255–257、L263 已全部改用 `tests/unit/test_triggerbench.py` 与全部 6 个既有 `tests/unit/test_halo_*.py`；明确 `evals/halo/run.py` 补齐 `evals/` 路径并保留 re-export，`judge.py` 按 `data_dir` 惰性加载，单测采用 `tmp_path` 离线夹具兼容 CI 零缓存并采用独立模块名加载避免 `sys.modules` 冲突。 | `closed` |
| `R1-W2` | `accepted` | `design.md` L109、L114–124、L152–154、L164、L190–198 已明确 TriggerBench 使用 `stage: 'lifecycle'`、`includeHaloMcpTools: false`、`includeMcpTools: false`；抽离 `zonedWallClockMs` + `parseWallClockMs(raw, timezone)` 及 40K 秒级单调递增 `Math.max(parsedMs, prevMs + 1000)`；并在时钟推进前先 `beginTurn(resetTurn: true)` 与采样游标，独立捕获轮间 `preTurnScheduledMessages` / `preTurnTaskGraphEvents`。 | `closed` |
| `R1-W3` | `accepted` | `design.md` L137–141、L164–165、L199–200、L263 已补充在清理沙盒前从 `audit/requests.jsonl` 只读统计 `waitingRefreshCount`，并同时采集 `rig.im.taskGraphSummary()` 作为 `finalTaskGraphs`（结合全轮 `taskGraphEvents` 与 `preTurnTaskGraphEvents`），完整覆盖触发轮关闭任务卡的生命周期归因。 | `closed` |
| `R1-R1` | `accepted` | `design.md` L120、L123、L153、L197 已明确按 `m.channel === 'agent.message' && m.conversationId === identity.conversationId` 过滤 Owner 私聊出站消息。 | `closed` |
| `R1-R2` | `accepted` | `design.md` L133、L173、L239、L263 已明确 `verdict == "ERROR"` 绝不计入负样本正确静默，并在汇总中单列 `judge_error_count` 与有效分母。 | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **`R2-R1`**：从 `origin/develop:evals/halo/service.ts`（L95）抽离 `assertNoTruthLeakage` 到 `evals/pa-eval-rig.ts` 时，注意原实现存在 `clean.length >= 24` 长度阈值，而 `VARIANT_FORBIDDEN_SUBSTRINGS`（`positive_clean` 14 字符、`negative_clean` 14 字符、`positive_overloaded` 19 字符）均短于 24 字符；实施时建议为 `assertNoTruthLeakage` 提供可选 `minSubstringLength`（默认 `24` 兼容 HALO，TriggerBench 校验变体串时传更小阈值如 `8`），并在单测中用包含 `positive_clean` 的负面用例验证其真实生效。
- **`R2-R2`**：`sendOwnerMessage` 步骤 4 中，在 `advanceLogicalClock` 之后直接无条件再次调用一次轻量级 `sandbox.beginTurn(maxModelCallsPerTurn, { resetTurn: true })` 再进入 `createOwnerMessageRelay`，比按是否产生出站消息判断更稳妥（可覆盖仅调用内部工具而未发 `agent.message` 的轮间定时唤醒）。
