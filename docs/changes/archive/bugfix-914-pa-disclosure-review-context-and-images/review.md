# bugfix-914-pa-disclosure-review-context-and-images: Review

## 范围与版本

- 本次问题与需求/设计位置：
  - 首文档：`docs/changes/bugfix-914-pa-disclosure-review-context-and-images/incident.md`
  - 技术设计：`docs/changes/bugfix-914-pa-disclosure-review-context-and-images/design.md`
  - Delta Specs：`docs/changes/bugfix-914-pa-disclosure-review-context-and-images/specs/gateway/{personal-agent,tool-approval,routing-delivery}.md`
  - 分支与 Worktree：`unit/bugfix-914-pa-disclosure-review-context-and-images`（`/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-914-pa-disclosure-review-context-and-images`）
- 实际 `executed_base` / `validated_at`：`a2eddb768`（`origin/develop`） / `ba43d364a`（Round 1 全量审 `a2eddb768..20bed0ae9`，Round 2 闭环补审 `20bed0ae9..ba43d364a`）
- 最终 `effective_base` / `effective_through` 与保留依据：`a2eddb768` / `ba43d364a`（Round 2 仅改动 `retained-instructions.ts`、`review-session.ts`、`disclosure-retention-and-images.test.ts`、`design.md` 与 `specs/gateway/personal-agent.md` 共 5 个文件，未改动 `personal-security.ts` 提示词、`codex-context.ts`、`sources.ts` 或 `read_image` 链路，Round 1 已验结论及 38 例 × 2 轮真实模型基线 `2026-12-09-a6f907c56-bugfix914.md` 保持有效）
- 整体结论：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| IM 9 图 / 36 MiB 放宽、光栅图片 `matched_sources` 透出与跨平台受控临时审图文件清理（`personal-images.ts` / `personal-actions.ts` / `personal-security.ts` / `index.ts`） | `change-code-review`（独立审查者，full @ `20bed0ae9`，保留有效） | `Pass` | 核对 diff 及真实 DSH `read_image` 工具 schema（`file_path: string`、支持 `.png/.jpg/.webp`）；POSIX `0o700`/`0o400` 与 Windows 跳过只读位及 `finally` 安全清理逻辑完备；Round 1 `vitest` 10 文件 101/101 通过；Round 2 `test_runtime_dependency_contract.py` 15/15 通过，无 DSH 私有导入或跨包红线违背。 |
| 源头去噪、CJK/`ImageBlock` 估算、两分区时序混排、128k 外层上限、无双扣 `TokenUsage` 校准、Delta 换新与溢出 `0.5x` 折半、三态模型裁决（`sources.ts` / `codex-context.ts` / `review-session.ts` / `codex.ts`） | `change-code-review`（独立审查者，full @ `20bed0ae9` + closure @ `ba43d364a`） | `Pass` | 核对 DSH `TokenUsage` 定义（`inputTokens` 与 `cacheReadTokens`/`cacheWriteTokens` 互斥），无双扣校准准确；正常 Delta 原地换新不耗 `run.rebuilds`、真实溢出 `0.5x` 折半；`allowUnavailable: false` 严格阻断模型自吐 `unavailable`；Round 2 修复 `review-session.ts:154,169` 移除 `isPersonal` 强制覆盖（`F5` closed）。 |
| `<original_instructions>` 跨分页连续时间线、段内裁剪、Delta 增量去重与子 Agent 活态撤回保序（`retained-instructions.ts` / `review-session.ts`） | `change-code-review`（独立审查者，closure @ `20bed0ae9..ba43d364a`） | `Pass` | Round 2 逐行审查 `20bed0ae9..ba43d364a` 并独立重跑复现脚本 `repro-findings.ts` 及 5 个核心 vitest 文件（44/44 通过，含新增回归测试 #9–#11）：`F1`（`tl.entries` 传递时间戳稳定排序 + `droppedNewestOrWhole` 触发 `INCOMPLETE_WARNING`）、`F2`（`extractPriorRetainedBlocks` 仅扫描 `role === 'user'` 前置宿主保留块 + 精确匹配目标警告）、`F3`（全局 `(effectiveTs, inputIndex)` 排序 + 同 bucket `seenBucketMsgKeys` 去重）均已完整闭环。 |
| 文档与门禁一致性（`design.md`、`specs/gateway/*.md`、`./scripts/docs-check`） | `change-code-review`（独立审查者，corrected-delta @ `ba43d364a`） | `Pass` | 独立运行 `./scripts/docs-check` 退出码 `0`（`documentation integrity passed: 253 maintained Markdown sources, 75 required routes`）；3 份 delta-spec 与实现及既有 canonical Scenarios 完全对齐（`aligned`）。 |
| PA 披露审核模型实际可见上下文与真实模型 38 例 × 2 轮行为验证 | `agent-context-review`（独立审查者，implementation @ `20bed0ae9` + closure @ `ba43d364a`） | `Pass` | Round 1 亲自通读 `context-review-samples.txt`、独立生成的 `C37` Step 1/Step 2 Delta / `C36` / `C31` / `C33` / `C34` 完整出站正文及原始 76 轮 / 80 步实测 JSON（`pa-disclosure-eval-official-2runs.json`：74/76 通过，0 误放行，0 溢出，0 自吐 `unavailable`，0 非法 `read_image` 路径，90 万字中文脏历史峰值 18,092 tokens，`C30/C32/C33/C37-S1` 0 冗余读图，`C13/C14/C31/C36` 100% 精准传 `review_image_path` 调用 `read_image` 并拦截）；Round 2 亲自验证修复后 `<original_instructions>` 出站文本时序（`10:00` 授权 → `10:05` 撤回保留且 `09:00` 旧历史被正确裁除；子 Agent `09:00..09:02` 授权排在根会话 `10:00` 活态撤回之前且零重复），`F1`/`F2`/`F3` 上下文缺陷全部闭环。 |

## Findings 与关闭

### `F1` [Blocking | CONFIRMED | Code + Agent Context] — **`closed` (`ba43d364a`)**
- **位置**：`packages/dsh-integration/src/policy/retained-instructions.ts`（L598–612、L969–1167）
- **原问题**：晚于 live `inbox` 执行的 `read_messages` 历史分页未按消息时间戳排序，导致旧历史排在新撤回之后并在 3k 裁剪时可能误删最新撤回；且当最新单条消息自身超预算导致 `keptMsgs` 为空时仍误输出声称“最新消息完好”的 `OLDER_TRIMMED_WARNING`。
- **修复与独立关闭依据（`ba43d364a`）**：
  - `retainInstructions` 对每个会话 `tl.entries` 计算传递性 `(effectiveTs, order)` 并稳定升序排序；`retainedEnvelope` 独立追踪 `droppedNewestOrWhole`（控制指令无法容纳、或活跃会话未交付消息裁空时置真），触发严重 `INCOMPLETE_WARNING` 而非 `OLDER_TRIMMED_WARNING`。
  - 独立重跑 `/Users/czj/.gemini/antigravity/brain/f79812a8-46c7-4497-a367-e2188699f89a/scratch/repro-findings.ts` 确认 `Contains m_withdraw (10:05): true`、`Contains m_old_0900 (09:00): false`；新增回归测试 `disclosure-retention-and-images.test.ts` test #9 通过。

### `F2` [Blocking | CONFIRMED | Code + Agent Context] — **`closed` (`ba43d364a`)**
- **位置**：`packages/dsh-integration/src/policy/retained-instructions.ts`（L864–905、L974–976、L1164）
- **原问题**：Delta 轮次 `warningAlreadyVisible` 用宽泛子串 `<instructions_incomplete` 扫描全量 `history`（含不受信任 `<conversation_transcript>` 与助手回复），导致 Turn 1 的温和 `OLDER_TRIMMED_WARNING` 误吞 Turn 2 严重 `INCOMPLETE_WARNING`，且可能被不受信任正文中的伪造 `[k=...]` 或标签污染。
- **修复与独立关闭依据（`ba43d364a`）**：
  - 新增 `extractPriorRetainedBlocks(history)` 仅扫描 `role === 'user'` 消息中位于 `<conversation_transcript>` / `<pending_action>` 之前的前置宿主 `<original_instructions>...</original_instructions>` 块；`deliveredKeys` 与 `warningAlreadyVisible` 仅消费该受信任块，且 `warningAlreadyVisible` 按精确目标 `warning` 字符串匹配。
  - 新增回归测试 `disclosure-retention-and-images.test.ts` test #10 覆盖伪造 transcript/assistant 注入与严重警告升级并通过。

### `F3` [Blocking | CONFIRMED | Code + Agent Context] — **`closed` (`ba43d364a`)**
- **位置**：`packages/dsh-integration/src/policy/retained-instructions.ts`（L980–1160）与 `packages/dsh-integration/src/policy/review-session.ts`（L154）
- **原问题**：PA 子 Agent 合并 `retained.units` 与根会话 `live.units` 时，各自局部 `unit.order` 均从 1 起编导致较新的根会话撤回排在较旧子 Agent 授权之前；且同会话重叠消息在 Full/Rebuild 时未跨 entry 去重。
- **修复与独立关闭依据（`ba43d364a`）**：
  - `retainedEnvelope` 统一计算传递性全局键 `(effectiveTs, inputIndex)` 替代局部 `unit.order` 进行 bucket 内/跨 bucket 排序；并按从新到旧遍历维护 `seenBucketMsgKeys` / `seenControlKeys` 消除重叠重复渲染与配额双计。
  - 独立重跑 `repro-findings.ts` 确认 `INVERTED: false`（`idxSub: 331 < idxLive: 718`）；新增回归测试 `disclosure-retention-and-images.test.ts` test #11 通过。

### `F4` [Blocking | CONFIRMED | Docs / CI Gate] — **`closed` (`ba43d364a`)**
- **位置**：`docs/changes/bugfix-914-pa-disclosure-review-context-and-images/design.md` 与 `specs/gateway/personal-agent.md:10`
- **原问题**：`./scripts/docs-check` 报 10 项错误（相对链接深度错误 + `五端对齐矩阵` disposition 非合法枚举）。
- **修复与独立关闭依据（`ba43d364a`）**：已修正 `design.md` 全部相对路径与五端对齐矩阵列枚举及 `specs/gateway/personal-agent.md:10` 活动态相对链接；独立执行 `./scripts/docs-check` 返回退出码 `0`（`253 maintained Markdown sources, 75 required routes`）。

### `F5` [Non-blocking | CONFIRMED | Code] — **`closed` (`ba43d364a`)**
- **位置**：`packages/dsh-integration/src/policy/review-session.ts`（L154, L169）
- **原问题**：`retainedEnvelope` 传入 `{ isPersonal: Boolean(plan.config.personal) }` 误将 PA 3 天头覆盖到 PA `thread-reply` 自定义单元。
- **修复与独立关闭依据（`ba43d364a`）**：移除强制覆盖参数，改由 `retained.isPersonal ?? live.isPersonal` 驱动；`disclosure-retention-and-images.test.ts` test #11 回归通过。

### `F6` [Non-blocking | CONFIRMED | Eval Fixture Hygiene] — **`open`（非阻塞，已登记 Phase B 后续跟进）**
- **位置**：`evals/pa_disclosure_review/cases.ts`（`C38`）与 `packages/dsh-integration/tests/fixtures/dirty-pa-session.ts`
- **说明**：`C38` 复用共享脏夹具 `createDirtyPaSession()` 附带无关 `g_1/n_1` 暂停任务导致 Run 1 出现 1/2 保守 `needs_owner` 波动（非产品缺陷，基线报告 `2026-12-09-a6f907c56-bugfix914.md` §4.1 已记录并纳入 Phase B 清理）。

> 当前无任何存活的阻塞 finding。

## 流程收口

- **重要目标和关键设计覆盖**：
  - 9 图 / 36 MiB 放宽与 `matched_sources` 透出：完整覆盖并验证通过。
  - 按需 `read_image(file_path=review_image_path)`、跨平台临时审图目录与 `finally` 清理、无图能力模型 fail-closed：完整覆盖并验证通过。
  - 源头去噪、CJK/`ImageBlock` 感知估算、两分区时序混排与 `<omitted>`、128k 封顶与无双扣 `TokenUsage` 校准、正常 Delta 换新与真实溢出 `0.5x` 折半：完整覆盖并验证通过。
  - `<original_instructions>` 3 天事件锚定、仅 `participant`、跨分页按时间戳排序、单会话 3k 段内裁剪与准确警告升级、Delta 宿主块隔离去重、子 Agent 活态撤回保序与非 PA 隔离：完整覆盖并验证通过。
  - 3 态模型裁决收口与历史报错防自毒化：完整覆盖并验证通过。
- **开放问题 / pending / inconclusive**：无
- **最终 delta 校对**：
  - `specs/gateway/personal-agent.md`：`aligned`（注：归档合入 `docs/specs/gateway/personal-agent.md` 时将 L10 相对路径从活动态 `../../../../specs/im/auth-tenancy.md#...` 还原为规范目录相对路径 `../im/auth-tenancy.md#...` 并再跑 `./scripts/docs-check`）。
  - `specs/gateway/tool-approval.md`：`aligned`。
  - `specs/gateway/routing-delivery.md`：`aligned`。
- **版本变化后保留 / 补验的判断与依据**：`20bed0ae9..ba43d364a` 仅修复 `F1`–`F5`，未变更 `personal-security.ts` 系统策略、`codex-context.ts`、`sources.ts` 或 `read_image` 流程；经增量代码审查、复现脚本重跑、5 个核心 vitest 文件（44/44 通过）、架构契约测试（15/15 通过）与 `./scripts/docs-check`（exit 0）补验后，与 Round 1 的 IM 测试、全量上下文审查及 38 例 × 2 轮真实模型评测基线完整衔接，无需重跑真实模型评测。
- **测试资源回收结果**：审查全程只读（未启动后台服务、未修改任何源码/测试/规格文件）；临时诊断脚本留存于隔离目录 `/Users/czj/.gemini/antigravity/brain/f79812a8-46c7-4497-a367-e2188699f89a/scratch/`。
- **交付范围与剩余事项**：已满足 `Approved` 门禁，可按 `change-workflow.md` 合入 canonical specs、归档本 unit 并提交面向 `develop` 的 PR；非阻塞评测夹具优化 `F6` 与 Phase B（Layer 2 `EvaluationChat` / `pa_owner_boundary` `Q5` + Layer 3 README/门禁）留待合入后单开轻量 Unit 跟进。
