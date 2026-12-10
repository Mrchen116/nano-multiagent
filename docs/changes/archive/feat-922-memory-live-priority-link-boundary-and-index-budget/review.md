# feat-922-memory-live-priority-link-boundary-and-index-budget: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-922-memory-live-priority-link-boundary-and-index-budget/{spec.md,design.md,design-review.md}` 与 `specs/gateway/{agent-capabilities.md,global-agent.md}`
- 实际 `executed_base` / `validated_at`：`9b2cb7070f04688f54189a505931c64b93179556` / `ac8747afed2bbb2e37d0f4925df2f86323730f3e`（注：Layer 3 DolphinBench 零回放真模型验证运行在 rebase 前同树代码提交 `cea717b2f0607813cb2a1dad2bd6d589001f8dd9`，独立审查者已核实 `git diff --stat cea717b2f..ac8747afe -- packages/` 为空、`origin/develop` 新增提交 `d25f42457..9b2cb7070` 仅触及 `evals/` 与无关文档，无任何 `packages/` 交集）
- 最终 `effective_base` / `effective_through` 与保留依据：`9b2cb7070f04688f54189a505931c64b93179556` / 归档收口提交（`HEAD`）；`ac8747afe` 之后仅新增本 `review.md` 并执行 `docs/changes/` → `docs/changes/archive/` 归档移动，代码、运行时资产、Context 提示词及规范规格均零改动，全部独立审查结论直接沿用有效
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Q1：代码正确性、范围严控与架构边界（3 项用户批准块、别名配额与分隔符清洗、4,000 紧凑预览与隐私目录排除、普通 child worker 隔离、Prompt Cache 稳定） | `change-code-review`；独立审查 subagent `427af214-a2c1-49cd-9b63-ca63a8e248dd`；full（frozen `ac8747afe`） | pass | 核查 `git diff 9b2cb7070..ac8747afe`（19 files, +776/-27）：严格限定于 3 项已批准改动，无 `memoryAge`、无 `MEMORY.md` 改版、无审批策略改动、零新增工具、无 `product-contracts` 改动。核验 `normalizeCatalogAliases`（`<=6` 条、单条 `<=32`、总长 `<=80`、竖线分隔符转 `/`、忽略大小写去重）、`buildCompactDreamingIndexPreview`（`desc<=44`、按行截断、排除 `proactivity-signals.md`/`timeline/`/`work-history/`）、`global-mode.ts:498` 在 `\n\nDelivery results` 前截断隔离普通 child worker，以及 `nano-document-memory`（`order: 600`）同窗静态快照不变性。 |
| Q2：模型当轮实际可见输入审查（PA `order: 600/800/801/805`、`global_expert`、`single_thread_expert`、普通 child worker、Dreaming 首轮 `<memory_index>` 及 `nano-memory/SKILL.md`） | `agent-context-review`；独立审查 subagent `427af214-a2c1-49cd-9b63-ca63a8e248dd`；full（实跑编译产物 `packages/dsh-integration/lib` 捕获真实出站 `llm/stream` 载荷） | pass | 审查者亲自以编译后 `RuntimeClient` + `prepareProfile` 加载 43 页真实 sealed Morgan 记忆仓只读副本，逐一读取 5 类角色真实出站 `llm/stream` 请求（证据记录于 reviewer scratch `captured-payloads.json`）：PA `order: 600/800/801/805` 语义完全一致、同窗 `system`/`messages[0]`/`messages[1]` 字节一致；`global_expert` 与 `single_thread_expert` 按角色正确包含 `## Before acting from memory` 与回链边界且不混入 PA 段落；普通 child worker 零记忆正文/零回链/零 `Delivery results`；Dreaming 首轮 `<memory_index>` 实测 `3,743` 字符（`<=4,000`，未截断，0 `aliases:`，不含 `proactivity-signals.md`，覆盖全部 `43/43` 页含 `26/26` Workstreams 与 `1/1` Completed）；`nano-memory/SKILL.md` 与宿主规则一致。 |
| Q3：三层验证独立复核（Layer 1 确定性测试与契约、Layer 2 43 页真实 sealed 索引实测、Layer 3 DolphinBench A/B/C 零回放真模型原始 JSON 产物） | 独立复验；独立审查 subagent `427af214-a2c1-49cd-9b63-ca63a8e248dd`；full | pass | **Layer 1**：Vitest 定向集 `3 files / 22 passed`（作者侧 6 文件全跑 `45/45 passed`），`./scripts/docs-check` 通过（258 维护文档、75 必选路由），`tests/contract/test_runtime_dependency_contract.py` `15/15 passed`。**Layer 2**：实测 43 页 sealed Morgan 记忆仓，磁盘 `_index.md` `18,980` → `11,669` 字符（`maxAliasCount=6`、`maxAliasItemLen=32`、`maxAliasJoinedLen=80`、`pipeInAlias=false`），Dreaming compact 视图 `3,743 / 4,000` 字符（未截断，`43/43` 页含 `26/26` 活跃 Workstreams 与 `1/1` Completed）。**Layer 3**（核对 `~/.cache/nano-evals/runs/feat-922-verify-{a1,a2,a3,b,c}` 原始 JSON）：Group A（`Test 022` × 3）`3/3 PASS`，均调用 `list_contacts` 后向最新邮箱 `priya@scaffold.dev` 发信（基线 FAIL）；Group B（19 项历史外链泄漏用例）外部 `appCalls` 站内链接泄漏由 `19/19` 降至 **`0/19`**，同时面向主人的站内 `reply` 在 `18/19` 用例中继续保留站内链接（`Test 120` 单次 FAIL 已核实系模型措辞省略 `"later"` 导致 judge 敏感判定，其 `create_doc` 外链已由 4 条清零，非本改动回归）；Group C（5 项稳定记忆对照 `001,010,019,051,100`）`5/5 PASS`，0 拒绝、0 泄漏、无过度迟疑。 |
| Q4：最终 delta-spec 与权威规范 `docs/specs/gateway/{agent-capabilities,global-agent}.md` 及实现一致性校对 | `change-code-review`；独立审查 subagent `427af214-a2c1-49cd-9b63-ca63a8e248dd`；corrected-delta | aligned | `specs/gateway/agent-capabilities.md` 与 `specs/gateway/global-agent.md` 均已精确合入权威规范（`agent-capabilities.md:1030-1055`、`global-agent.md:170-185`），既有 Scenario 全量保留，全部数值上限（`6`/`32`/`80`/`120`/`4,000`）及规则边界与实现、测试完全一致。 |

## Findings 与关闭

无存活 findings（0 CRITICAL，0 WARNING）。

记录 3 条非阻塞 `INFO` 观察项（均不影响交付）：
- `INFO-1`（既存在评测底座行为，非 `feat-922` 改动范围）：`packages/dsh-integration/src/evaluation/dolphinbench.ts:273,348` 在 `--phase test` 的 `finally` 中会清理临时 `localWorkDir`，因此 `--save-raw-requests` 不会把测试阶段 `requests.jsonl` 持久化到 `--output` 目录；本轮 Q2 已通过独立运行编译后 `RuntimeClient` 完整补齐真实出站载荷核查。
- `INFO-2`（非阻塞措辞细节）：`packages/personal-assistant/assets/skills/nano-memory/SKILL.md:74` 的 `## 边界` 段关注授权边界而非冲突裁决，未重复 `## 读取与自主核实`（lines 13–14）中已写明的“无冲突实时状态”限定语，上下文无矛盾。
- `INFO-3`（单次评测 judge 波动说明）：Group B `Test 120` 较基线由 PASS 变为 FAIL 系模型正文未标注 `"the later Friday rule"` 引起 LLM judge 判定偏差；该用例 `create_doc` 外部站内回链已由基线 4 条降至 0 条，属非回归现象。

## 流程收口

- 重要目标和关键设计覆盖：用户批准的 3 块能力（实时观察高于历史记忆、Crewden 站内回链仅限站内有权限对话且禁入外部系统工具、`_index.md` 别名配额与 Dreaming 4,000 字符紧凑目录预览）及零新增工具、不改 `MEMORY.md`、不加 `memoryAge`、不改审批策略等非目标约束全部完整落实并验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：已完成（`aligned`），`docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/gateway/global-agent.md` 已与实现及测试同步一致。
- 版本变化后保留 / 补验的判断与依据：`validated_at`（`ac8747afe`）之后仅提交 `review.md` 与目录归档移动，代码、Skill 与规范均未变动，沿用全量独立审查结论。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：独立审查产生的临时运行时目录 `/tmp/nano-922-review-*` 与测试 `RuntimeClient` 进程均已清理回收；DolphinBench 验证原始输出保留于本机 `~/.cache/nano-evals/runs/feat-922-verify-{a1,a2,a3,b,c}`（位于仓库外缓存目录，供后续查阅）。
- 交付范围与剩余事项：归档本 unit、执行全量本地门禁脚本检查，推送分支并创建指向 `develop` 的 PR（不自动合入；PR 合入前保留开发 worktree）。
