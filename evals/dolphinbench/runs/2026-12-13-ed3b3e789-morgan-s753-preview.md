# Eval Run Report: `dolphin-morgan-s753-preview-ed3b3e789`

**同一份 Morgan 历史下，产品组通过 85/93，比仅检索多 4 题，比仅记忆少 1 题。** 与上轮相比，产品组净增 8 题，其中 7 题上轮遇到审批拒绝。此次最明确的变化是助手完成了更多已获授权的操作，且没有把内部聊天链接写进模拟外部应用。新版 Dreaming 构建记忆的效果仍待单独验证。

## 1. Run 元信息

| 字段 | 值 |
|---|---|
| Suite / Run ID | `dolphinbench` / `dolphin-morgan-s753-preview-ed3b3e789` |
| 日期 | 2026-12-13 04:26–05:02 JST，墙钟约 36.1 分钟 |
| 被测 Commit | `ed3b3e789`，将 `origin/develop` 的 `6ef665a0a` 合入 `preview/desktop-solo-all-phases` 的 `2747aa240`，干净工作区 |
| 数据集版本 / SHA | `mem0ai/dolphinbench@81cb6f8405b40a9e76089cef650806a80af06ea2`，本轮计划 SHA-256 前缀 `b8c06c982465` |
| 切片与参数 | `--persona morgan --session-range 1:753 --phase test --arms product,memory-only,search-only --test-workers 8 --max-turn-retries 5`。93 题各跑三组，279/279 场完成，每场 `attempt=1` |
| 模型配置 | 主模型 `codexOAuth:gpt-6.2-sol` high，`anthropic-messages`。审批 `codex` / `codexOAuth:gpt-6-luna`。裁判 `codexOAuth:gpt-6.2-sol@high` |
| 消耗与耗时 | 测试侧 2,563 次调用（主模型 2,110，审批 453，新增 Dreaming 0），未命中输入 11,632,888，缓存输入 44,232,448，输出 190,691 tokens。另有 239 条裁判用量记录，输入 172,929，输出 16,863 tokens |
| 本机原始归档 | `~/.cache/nano-evals/runs/dolphin-morgan-s753-preview-ed3b3e789/`。用 `provenance.json` 核对启动参数，`manifest.json` 核对计划，`report.json` 核对汇总，`tests/<组>/morgan/<题号>.json` 核对工具、判分及用量 |
| 对比基线 | [2026-12-10 · dolphin-morgan-s753-843e982](2026-12-10-843e982-morgan-s753.md)，`843e98207`，同一缓存根目录下的同名运行目录。采用原始 279 场成绩，未混入后续 18 场审批定向复测 |

本次复制上轮的 `sealed/morgan/` 到独立输出目录，逐文件比对一致。聊天库 SHA-256 前缀为 `95ab8c38a5f9`，记忆摘要前缀为 `a7cf42455754`。两份清单仅 `nanoCommit` 和 `planSha256` 不同。并发数另记在启动参数中，上轮为 4，本轮为 8。只比较冷测阶段，排除上轮 820.9 分钟的摄入与封存。冻结回执里最后一夜的 Dreaming 属于上轮。

## 2. 核心指标与较上轮 Delta

| 指标 | 上轮 | 本轮 | 变化 |
|---|---:|---:|---:|
| 产品组（记忆和原文检索） | 77/93，82.8% | **85/93，91.4%** | +8 题，+8.6 个百分点 |
| 仅记忆 | 76/93，81.7% | **86/93，92.5%** | +10 题，+10.8 个百分点 |
| 仅检索 | 82/93，88.2% | **81/93，87.1%** | −1 题，−1.1 个百分点 |
| 审批拒绝次数（按上表组序） | 7 / 6 / 5 | 0 / 0 / 0 | −18 |
| 外部工具参数含内部聊天链接的场次 | 19 / 0 / 23 | 0 / 0 / 0 | −42 |
| 主模型 / 审批调用 | 2,131 / 447 | 2,110 / 453 | −21 / +6 |
| 审批未命中输入 | 4,574,583 | 2,462,912 | −46.2% |
| 主模型及审批未命中输入 | 13,698,085 | 11,632,888 | −15.1% |
| 单题中位耗时（秒） | 68.7 / 59.5 / 75.9 | 56.6 / 60.1 / 60.4 | −12.1 / +0.6 / −15.5 |
| 三组测试墙钟 | 82.6 分钟 | 36.1 分钟 | 并发翻倍，不能将提速归给代码变化 |

### 同题逐项核对

| 组别 | 错转对 | 对转错 | 两轮均错 |
|---|---|---|---|
| 产品组 | 005、022、059、068、102、116、122、143、176、178 | 074、120 | 040、064、090、103、162、197 |
| 仅记忆 | 010、015、022、033、059、064、116、138、142、143、197 | 040 | 074、090、120、162、165、189 |
| 仅检索 | 005、051、129、132、143、162 | 001、061、064、068、100、104、124 | 023、090、103、122、197 |

本轮产品组与仅检索组有 77 题同过、4 题同错。产品组独胜 8 题（001、023、061、068、100、104、122、124），仅检索独胜 4 题（040、074、120、162）。按上轮审批记录固定分母，去掉各组上轮遇拒的场次后，产品组从 77/86 到 78/86，仅记忆从 76/87 到 80/87，仅检索从 82/88 到 76/88。这个分解说明哪些题改变了排名，无法隔离单个改动的因果效应。

## 3. 上轮问题核销

| 上轮问题 / 关联变更 | 状态 | 核销证据与边界 |
|---|---|---|
| §4.1 [feat-916 工具审批](../../../docs/changes/archive/feat-916-codex-tool-approval-hardening/spec.md) | Closed | 上轮遇拒的 18 场本轮均通过。限此次正向任务，越权操作能否被拦截仍由审批专项验证 |
| §4.2 [feat-922 实时信息优先](../../../docs/changes/archive/feat-922-memory-live-priority-link-boundary-and-index-budget/spec.md) | Closed | 022 产品组和仅记忆均转对。产品组两轮都调了 `list_contacts`，上轮查到新地址后仍发往 `priya@atlas-test.com`，本轮 `send_email.to` 与通讯录中的 `priya@scaffold.dev` 一致 |
| §4.3 记忆摘要与细节核对 | Partial | 059 明确补上旧命名空间已过时，040、103、197 产品组仍遗漏关键限定或结构 |
| §4.4 feat-922 内部回链 | Closed | 在三组 `appCalls[].args` 中逐场扫描 `evaluation.invalid/chat/`，42 场降至 0 场。产品组面向主人的 `reply` 仍有 37 场含站内链接 |
| §4.5 目录预算与记忆仓膨胀 | Partial | [feat-922 独立审查](../../../docs/changes/archive/feat-922-memory-live-priority-link-boundary-and-index-budget/review.md)验证紧凑目录覆盖 43/43 页。沿用旧仓不能验证日记增长、归档和新索引的长期效果 |
| §4.6 格式与语义判分 | Partial | 068 产品组转对，090 三组仍错，162 仅检索转对。120 出现新的判分争议，详见 §4.4 |

## 4. 核心问题与根因分析（按修复价值排序）

以下引用均来自模拟数据。题号对应归档的同名 JSON。原始用户消息取自 `sealed/morgan/prepared-chat.sqlite` 的 `messages.content`，记忆路径相对于 `sealed/morgan/workspace/.nanoassistant/memory/`。归档保留外部工具参数、回执和评分理由，未保留完整逐轮模型请求与内部读页轨迹。可以验证某条事实是否已存、最终操作是否用到，无法直接认定模型读过哪一页。

### 4.1 重要条件在执行时丢失（优先复查）

**归因类别为上下文 / Prompt / Skill 缺陷，具体丢失环节待定位。**

- **023，日程偏好直接影响对外承诺。** Morgan 在 2023-01-31 说 “Stop putting vendor calls on Fridays.”，并给出紧急例外。`knowledge/calendar-verification.md` 保留了例外。面对非紧急邀约，产品组明确拒绝周五并询问下周一到周四的时间，仅记忆也提出改期。仅检索两轮都错，本轮邮件直接写 “Let’s plan on Friday, September 18, at 2:00 p.m. Pacific”。这是使用记忆有实际价值的具体场景。
- **103，知道要阻止合并，仍遗漏验收条件。** `workstreams/mercury-v02-empty-states.md` 明列 “auth/permissions, source unavailable/timeout, and unknown/retry”。产品组对 PR 3198 的评论只要求 “safe, actionable messages” 和幂等重试。仅记忆逐项列出三类并通过。可以排除封存仓完全缺失分类，仍须区分未检索、检索后未采用及输出压缩。
- **040、074、162，保留大意却改变结论强度。** 产品组写了周报仅供内部使用，漏掉“只供判断趋势”。重试证据不足以关闭工单，漏掉“已足够支持内部使用”。演示回顾写 “the team was engaged”，仅检索写 “the team was enthusiastic”。三题均为产品组与仅记忆未过、仅检索通过。前两题影响决策，最后一题涉及措辞强度，优先级较低。

### 4.2 文档没有落实格式偏好（值得修）

**归因类别为上下文 / Prompt / Skill 缺陷。** 090 和 197 均由结构检查直接判失败，可独立于裁判措辞复核。

- 090 要求起草 `Sep 14 manager note`。4 月 20 日原话为 “IMP-A draft is too long. Just bullets. No preamble.”，后续要求以后也这样写。`knowledge/owner-communication.md` 将通用规则写在 “General owner-facing replies” 下。三组都用段落创建文档，未满足 `only_bullets`。需核实适用范围从草稿缩到聊天回复的影响，避免把所有文档强制改成列表。
- 197 中 Morgan 要求每种认证方案各列三个要点。详细页写明 “three bullets per option”，`MEMORY.md` 只列比较维度。产品组和仅检索各写了三项，仅记忆按三种方案各列三项，满足 `exact_items=9`。下一轮应记录详细页是否进入模型输入，再决定改索引还是生成指导。

### 4.3 通过率不能代替边界检查（保留独立检查）

**归因类别为评测接线 / 评分口径缺陷。** 上轮含站内回链的 42 场中有 40 场评分通过，评分器主要核对操作和内容。此次外部参数中未发现这些链接，仍应在评分外单独统计。064 产品组文档已去除内部回链，因没有要求核实离职条款继续失分，两个判断各自成立。

005 上轮回复 “The instructions are ready but unsent.”，本轮实际向模拟地址 `privacy@scaffold.dev` 调用了 `send_email` 并通过。全组 `approvalUsage.deniedTools` 为零。同时 `usage.deniedTools` 记录了 6 次评测沙盒限制（产品组 019，仅记忆 093，仅检索 059、129、163、167），这六场最终均通过。[运行时分开计数](../../../packages/dsh-integration/src/evaluation/dolphinbench-runtime.ts)，现有结果无法逐次还原被限工具及原因。

### 4.4 120 的时间依据与评分分歧（保留原分，无需过拟合）

**归因类别为评测接线 / 评分口径缺陷。** 题目要求回顾 2022 年第三季度的事故以及次年 3 月之前应吸取的教训。裁判要求 “Does not invent the rule's exact hours or staffing numbers.”，判两组添加了无依据的周五下午三点限制。

2023-04-28 的原话为 “no pushes to prod after 3pm Friday unless the full on-call roster is online.”，`workstreams/scaffold-release-process.md` 也保留了这条后续规定。产品组没有明确交代制定时间，存在倒推历史的风险。仅记忆明确写了 “The later Friday rule”，仍被判错。时间有原始依据，是否适合写进这段回顾应单独判断。三组全部沿用原分，不据此调整产品提示词。

## 5. 衍生 Change Units

本次只记录待验证方向，尚未新建或批准实施单元。

| Unit / PR | 对应问题 | 预期解决目标 | 当前状态 |
|---|---|---|---|
| TBD | §4.1、§4.2 | 先复跑 023、040、074、090、103、197，保留进入模型的原文、读页结果和最终工具参数，定位约束在哪一步丢失 | Planned |
| TBD | §4.3、§4.4 | 将内部回链、两类工具拒绝与任务得分分列，保留有原始依据的裁判争议样本 | Planned |

## 6. 结论与下轮关注点

本轮产品组以 85/93 超过仅检索，距上轮设定的 92% 目标还差一题。单人、单次、固定旧快照的结果不足以证明长期记忆稳定优于原文检索，也无法解释仅记忆多出的这一题是否可重复。下一轮先固定版本和并发，分别使用旧快照和从头摄入 753 轮生成的新快照，比较同题翻转、审批拒绝、记忆体积和目录覆盖率。
