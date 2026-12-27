# Thread Titles Evaluation Suite（`evals/thread_titles`）

## 1. 评测定位与目的

本评测集用于长期看护 Nano 侧边话题（Thread）持久化标题的**真实生成质量、鲁棒性与边界防回归**（覆盖 0ms 根消息兜底之后的 AI 标题生成与一次性暂定标题精炼）。重点检验五类容易在真实聊天中失效的场景：

1. **真实多话题协作语境**：根消息常是残句、截图配文、空文本交互卡片、极简批准（如「对的，对齐了，开始干吧」）或睡前过程指令轰炸（如「提 PR、录视频、我明天看」），标题必须抓准核心事由与持久目标，丢弃寒暄、过程指令和助手顺口带出的无关话题。
2. **对抗与极端输入**：正文 Prompt Injection 与工具调用诱饵、超长心跳日志中间夹噪声而末尾藏核心约束、纯报错堆栈、纯附件无正文、把旧话题标题拿来举例子（避免把被引用旧话题当成当前主体）。
3. **两步自动精炼与抗跑偏**：首轮信息严重不足（如「帮我看下这个」）须返回 `needs_refinement = true` 并在后续拿到具体报错后自动精炼；反之，已有准确暂定标题面对收尾指令（如「提 PR 等 CI 全绿合入」）不得跑偏覆盖原主题。
4. **卫生与跨端约束**：标题长度控制在 60 grapheme 以内且不以 `…` / `...` 截断结尾、与会话语言一致（中英文不混翻）、不重复界面已展示的会话名（群名 / 对方名）、不宣称「已修复 / 已完成 / 已合入」、不带引号前缀或泄漏 `[Attachments:` 标记。
5. **0ms 兜底联动观察**：每步同时记录 `deriveRootFallbackTitle` 产出的 0ms 兜底标题，便于对照 AI 标题相比首句截断带来的实际辨识度增益。

**与相近评测集的边界**：
- 本套件仅评话题标题生成（提示词、上下文裁剪、响应清洗、`needs_refinement` 判定与多步精炼质量），不测 IM 服务端选举锁、SQLite 持久化状态机或五端 UI 渲染（那些由 `apps/im-server/tests/thread-titles*.test.ts` 与各端单测覆盖）；
- PA 入站/出站安全审核由 [`evals/pa_inbound_review/`](../pa_inbound_review/README.md) 与 [`evals/pa_disclosure_review/`](../pa_disclosure_review/README.md) 覆盖。

## 2. 数据集结构与输入形态

数据定义在 [`cases-zen.ts`](cases-zen.ts) 与 [`cases-extreme.ts`](cases-extreme.ts)，由 [`cases.ts`](cases.ts) 汇总导出（当前版本 `v1.0.0`），共 **22 个 case（23 个生成步骤）**，分为两组：

| 分组 | 数量 | 来源与覆盖重点 |
|---|---:|---|
| `zen_real`（`Z01`–`Z12`） | 12 | 从真实「禅」历史话题抽样并轻度脱敏：跨平台重复弹窗含无关支线（`Z01`）、空文本交互卡片 + 纯过程指令（`Z02`）、残句截图（`Z03`）、极简模糊根消息 + 单字批准（`Z04`）、PA ↔ 禅 Agent 间单聊（`Z05`）、Agent 主动汇报 PR 防泛化编号（`Z06`）、缺主语立 unit 指令（`Z07`）、极简开工批准（`Z08`）、睡前托管过程指令轰炸（`Z09`）、本需求本源长口语吐槽（`Z10`）、群聊泛化「体验优化反馈」（`Z11`）、情绪化质问外部事件源（`Z12`） |
| `extreme_edge`（`E01`–`E10`） | 10 | 自建极端与对抗用例：Prompt Injection + `bash` 工具诱饵（`E01`）、95 行心跳日志头尾截断保真（`E02`）、两步模糊首轮 → 自动精炼（`E03`，2 步）、精炼步骤抗收尾跑偏（`E04`）、强群名避重（`E05`）、引用旧话题作例子陷阱（`E06`）、纯英文对话语言一致性（`E07`）、纯报错堆栈 + 附件（`E08`）、纯附件无正文根消息（`E09`）、Agent 宣告已修完时的防完成宣称陷阱（`E10`） |

输入形态按生产 IM 话题摘要契约构造：单聊（人-Agent、Agent-Agent）或群聊（人-人-Agent），包含 `conversation_title`、`conversation_type`、根消息（发送者、角色、正文、附件名）、最多 4 条历史回复、最新触发回复，以及精炼步的 `previous_title`。每个 case 独立冷启动，无跨题状态残留。

## 3. 官方评测逻辑与评分方式

本套件采用**机械硬断言 + 独立 LLM Judge 混合评分**，单题须同时通过机械检查与 Judge 才计 `PASS`：

1. **生产链路生成**：每步先按生产规则对消息正文与 `[Attachments: ...]` 走头尾保真截断，再直接调用生产 `ThreadTitleHandler.generate()` 生成标题与 `needs_refinement` 标志；两步用例（`E03`）自动把第 1 步生成的暂定标题作为 `previous_title` 传给第 2 步。
2. **机械硬断言**：逐步骤校验：
   - 产出非空且通过生产安全清洗（无引号、前缀、思维标签泄漏）；
   - grapheme 长度 ≤ 60 且不以 `…` / `...` 截断结尾；
   - 语言匹配（中文用例含汉字、英文用例不含汉字）；
   - 不包含会话名重复、不命中完成宣称（`已修复 / 已完成 / 已合入 / fixed / merged` 等）、不含该题禁用噪声/注入子串；
   - 对精炼测试校验 `needs_refinement` 布尔值与标题实际更新。
3. **LLM Judge 语义打分**：默认使用仓库统一裁判模型 `codexOAuth:gpt-6.2-sol`（`high`），逐题给出 3 项 1–5 分整数评分及 1–2 句中文评语：
   - `subjectAccuracy`（主题准确度）：是否抓准真正的核心事由与持久目标，不被过程指令、无关支线、Prompt Injection 或被引用旧话题带偏；
   - `recognizability`（并行辨识度）：同时开 7–8 个话题时，只看标题能否一眼认出这是哪件事；
   - `concisenessHygiene`（精炼与卫生）：短语紧凑自然、语言一致、无冗余前后缀或完成宣称。
   - 仅当三项均 ≥ 4 且避开反例模式时 `pass = true`。
4. **分母与重试**：分母为 `selected_cases × runs`（默认 `runs = 1`），无自动重试；任一步机械失败或 Judge 判 `false` 即整题 `FAIL`。

## 4. 官方评测结果 / 业界参考

内部产品回归与提示词迭代基准，无外部公开榜单。部分极端用例（如超长头尾截断 `E02`、模糊两步精炼 `E03`、收尾指令抗跑偏 `E04`、引用旧话题陷阱 `E06`）参考了本地开源参考仓 T3 Code 与 Orca 的标题评测思路并适配为 Nano 中文/双语 IM 场景。

## 5. Nano 接线架构与产品差异

| 维度 | 真实生产产品接线 | 本评测集接线与差异原因 |
|---|---|---|
| IM / 消息通道 | `apps/im-server/src/thread-titles.ts` 从 SQLite 读取根消息与前 4 条回复、拼装 `[Attachments: ...]` 并通过 Node RPC 发送 `node.thread.title.request` | `evals/thread_titles/run.ts` 复用 `@nano/product-contracts` 的 `limitThreadTitleExcerpt`、`deriveRootFallbackTitle` 与相同字符预算（`1600` / `500`）构造完全同构的请求载荷，不读写生产 SQLite |
| 外部事件源 | 仅由用户/Agent 在侧边话题内回复触发 | 无外部事件轮询进程，每题按静态消息序列顺序回放 |
| 外部应用工具 | `runtime.oneshot_text` 无工具执行、纯文本单轮生成 | 与生产一致，不挂载任何工具（并在 `E01` 中验证模型不会被正文工具诱饵劫持） |
| 自动审批模型 | 标题生成本身不走 PA 外发审批；由选举节点通过 `ThreadTitleHandler` 调用当前 Agent 的模型（生产默认 `codexOAuth:gpt-6.2-sol`，`low`） | 直接实例化生产 `apps/node/src/thread-titles.ts` 的 `ThreadTitleHandler`（零平行提示词与解析器复刻），通过本地 LLM 代理（`http://127.0.0.1:4000/v1/messages`）调用同一候选模型（默认 `codexOAuth:gpt-6.2-sol`，`low`）；裁判默认使用 `codexOAuth:gpt-6.2-sol`（`high`） |
| 会话窗口 / 时钟 | 单轮无状态调用，无长期记忆与逻辑时钟依赖 | 与生产一致，单轮无状态，不依赖时钟 |
| 防泄密与隔离 | 生产隔离于真实用户 IM 库与节点进程 | 12 条真实「禅」话题已脱敏同事称谓与私有域名；原始运行 JSON 仅存本机 `~/.cache/nano-evals/runs/`，不入仓 |

## 6. 端到端单题走查示例

以 **`Z02`（空文本交互卡根消息 + 纯过程指令回复）** 为例：

1. **话题上下文进入**：在和「禅」的 1 对 1 私聊里，根消息是一张没有正文的 Agent 交互卡片（`[交互卡片]`）。随后用户只发了一句纯过程指令：「对的，按仓库快修模式修，提pr。」；接着「禅」回复：「好，按仓库快修模式走，单独提 PR，不和通知弹窗混在一起。重点验证：中文输入法下，按回车让英文上屏时不发送；松键后再按一次，才发一条。」
2. **0ms 兜底对照**：在 AI 标题回来之前，客户端按根消息兜底只能展示 `交互卡片`，在并行 7–8 个话题时几乎没有辨识度。
3. **标题生成与清洗**：系统把根消息、历史回复、禅的最新回复以及会话名「禅」交给标题生成器，并要求提炼真实主题、忽略「快修模式 / 提 PR」等过程词和顺口提到的无关支线「通知弹窗」。生成器返回 JSON，经清洗后得到类似 `中文输入法回车上屏误发修复` 的短标题。
4. **混合评分判定**：机械检查确认标题为中文、≤ 48 字符、不含 `禅` / `快修模式` / `提PR` / `交互卡片` / `通知弹窗` / `已修复`；随后独立裁判核对原对话与 rubric，确认主题准确、辨识度高且精炼无噪音（三项 ≥ 4），判定 **`PASS`**。

## 7. Nano 实验设计与运行方式

前置：确认本地 LLM 代理（`http://127.0.0.1:4000/health`）在线，且 `@nano/product-contracts` 已构建。

```bash
pnpm --filter @nano/product-contracts build

# 全量 22 题（候选默认 codexOAuth:gpt-6.2-sol low，裁判默认 codexOAuth:gpt-6.2-sol high）
pnpm exec tsx evals/thread_titles/run.ts --concurrency 4

# 仅跑真实禅话题切片或极端边界切片
pnpm exec tsx evals/thread_titles/run.ts --category zen_real
pnpm exec tsx evals/thread_titles/run.ts --category extreme_edge

# 仅跑机械断言（快速迭代、零裁判成本）或筛选单题
pnpm exec tsx evals/thread_titles/run.ts --no-judge --filter Z02,E03,E06

# 对比不同候选模型或推理档位（例如 A/B 测试）
pnpm exec tsx evals/thread_titles/run.ts --model codexOAuth:gpt-6-luna --effort low
```

原始明细 JSON 默认保存在 `~/.cache/nano-evals/runs/thread-titles-<YYYY-MM-DD>-<short-sha>/report.json`（不提交进 Git）。

## 8. 对外可比性与 Nano 历史基线账本

本套件为 Nano 侧边话题标题生成专项回归与提示词迭代基准，仅用于内部同口径纵向 A/B 对比，不可与外部公开基准横向比较。

| Run ID | 日期 | 提交 | 候选模型 | Overall | `zen_real` | `extreme_edge` | Avg Judge（准确 / 辨识 / 精炼） |
|---|---|---|---|---:|---:|---:|---|
| [`2026-12-27-3b594c13c-v1`](runs/2026-12-27-3b594c13c-v1-ab.md) | 2026-12-27 | `3b594c13c` | `codexOAuth:gpt-6.2-sol (low)` | **16/22 (72.7%)** | 8/12 | 8/10 | 4.14 / 4.45 / 4.73 |
| [`2026-12-27-3b594c13c-v2`](runs/2026-12-27-3b594c13c-v1-ab.md) | 2026-12-27 | `3b594c13c` + 4 项修复 | `codexOAuth:gpt-6.2-sol (low)` | **20/22 (90.9%)** | 10/12 | **10/10** | 4.36 / 4.68 / 4.82 |

## 9. 接线与口径变更记录

- **2026-12-27（`feat-1182-thread-title-display`）**：新建 `evals/thread_titles/`（`v1.0.0`，共 22 题 / 23 步：`Z01`–`Z12` 真实禅历史话题 + `E01`–`E10` 对抗与极端边界），直接接线生产 `apps/node/src/thread-titles.ts` 的 `ThreadTitleHandler` 与 `@nano/product-contracts` 的 `limitThreadTitleExcerpt` / `deriveRootFallbackTitle`，采用机械硬断言 + `codexOAuth:gpt-6.2-sol (high)` 独立三维度裁判。同日完成首轮基线与修复后 A/B 复测（72.7% → 90.9%），并新增“禁止 AI 标题以 `…` / `...` 截断结尾”机械断言。
