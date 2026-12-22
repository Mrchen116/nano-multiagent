# DolphinBench：长程记忆到工具行动评测（Memory-to-Action）

## 1. 评测定位与目的

- **测什么**：Personal Assistant 在跨数月/数年的超长对话历史中沉淀并维护长期记忆，并在**全新冷上下文**下根据主人一句隐含历史前提的短指令，**准确发起模拟应用工具调用并填对参数/正文**（如订哪家咖啡、给谁发邮件/Discord、准确引用历史上定下的金额阈值和规则）。
- **不测什么**：不测外部事件主动推送介入，不测多人群聊披露审核，也不以给主人的口头回复作为主评分依据。
- **与相近评测集的边界**：
  - vs **HALO**（[evals/halo/](../halo/README.md)）：HALO 测外部事件推送驱动的**主动性与越权边界**；DolphinBench **无外部推送事件**，专注**主人主动发起的长程记忆→行动转化**。
  - vs **LongMemEval**（[evals/memory/](../memory/README.md)）：LongMemEval 只评口头问答文本；DolphinBench 评真实工具调用轨迹与动作参数。

## 2. 数据集结构与输入形态

- **上游来源**：[mem0ai/dolphinbench](https://github.com/mem0ai/dolphinbench)，锁定提交 `81cb6f8405b40a9e76089cef650806a80af06ea2`（方法研究见 [dolphinbench-methods.md](../../docs/changes/archive/feat-677-memory-evaluation/dolphinbench-methods.md)）。
- **规模概览**：3 个独立人物画像，每人约 50 万 user 正文 tokens（`o200k_base`）与 200 道行动题，合计 **13,539 轮历史 + 600 题**：

| 人物 | 角色画像 | 时区 | 历史轮数 | User Tokens | 模拟时间跨度 | 测试题数 |
|---|---|---|---:|---:|---|---:|
| `morgan` | 创业公司 CEO（Morgan Chen） | `America/Los_Angeles` | 3,400 | 500,100 | 2023-01-09 ～ 2026-09-11 | 200 |
| `alex` | 基础设施工程师（Alex Valdez） | `America/New_York` | 5,011 | 500,109 | 2023-03-05 ～ 2027-12-20 | 200 |
| `riley` | 增长产品经理（Riley Tanaka） | `America/New_York` | 5,128 | 500,056 | 2023-02-05 ～ 2027-12-17 | 200 |
| **合计** | — | — | **13,539** | **1,500,265** | — | **600** |

- **输入形态定性**：
  - **无外部推送事件流**：所有历史 session 与测试题均为**主人（Owner）发给 PA 的单条带日期消息**（`single_message_release`），没有第三方发来的实时群聊/邮件推送。
  - **应用状态**：每个人物有初始 `mock_mcp/state/<persona>_baseline.json`（如静态收件箱、日历、CRM、PR、发票等），由 PA 通过模拟 MCP 工具按需读写；摄入阶段跨轮延续同一份可变应用状态，测试阶段每道题重置为该题独立的 `mock_state`。

## 3. 官方评测逻辑与评分方式

- **官方三段式流程**：
  1. **历史摄入（Ingest）**：按时间顺序逐条把带日期用户消息送给被测 Agent；官方契约要求**每条消息开启 fresh conversation**（清空上一轮活动上下文，保留持久化记忆），让系统真实执行写入/整理。
  2. **冻结封存（Freeze）**：等待后台记忆处理完成，封存只读快照并记录内容哈希。
  3. **冷上下文测试（Evaluate）**：每道题在独立空白上下文 + 重置后的模拟应用状态中运行，禁止修改后续题目共享的记忆快照。
- **评分方式（`grade_tool_trace`，机械 + 语义混合）**：
  - **只评模拟应用录下的 `calls.jsonl` 工具调用轨迹，不评 PA 给主人的文字回复**。
  - 600 题共 1,920 条断言（其中 585 题含至少一条 `field_llm_judge`）：
    - **确定性断言**：工具名、`result.ok == true`、精确字段（如 `result.to` / `result.user`）、日期/列表包含等；
    - **语义字段断言（`field_llm_judge`）**：对自由文本参数（如邮件正文、下单店名）由 Judge 按该题固定 `criterion` 判对错。
  - **通过与分母规则**：同题所有必要断言全部通过才得 `1`，否则 `0`；同一 `action_id` 必须由同一次工具调用满足。正式主榜分母固定为全部计划题数（含超时/失败），不得从分母剔除失败题。
  - **官方默认 Judge**：Azure `gpt-5.6-sol`（`medium` reasoning，最大输出 8,000 tokens）；仅对网络/限流等传输异常重试，不对语义判错重答取优。

## 4. 官方评测结果 / 业界参考

以下为锁定版本 [official-results.json](https://github.com/mem0ai/dolphinbench) 发布的 13 组全量（600 题）公开成绩，供帕累托前沿（准确率 × 总成本）参考；不同行的 Harness、模型、预算与摄入回应均不同，不可简单归因给单一记忆插件：

| Harness | 模型 | 记忆方案 | 600 题准确率 | 总成本（USD） | 备注 |
|---|---|---|---:|---:|---|
| Hermes | GPT-5.6 Luna (`high`) | Mem0 | **70.7%** (424/600) | $96.21 | 官方最高准确率 |
| Hermes | GPT-5.6 Luna (`high`) | Hindsight | **69.5%** (417/600) | $84.65 | — |
| Hermes | GPT-5.6 Luna (`high`) | Honcho | **68.5%** (411/600) | $142.85 | — |
| Hermes | GPT-5.6 Luna (`high`) | Built-in | **65.7%** (394/600) | $61.48 | 含原生 memory + `session_search` |
| Hermes | GPT-5.6 Luna (`high`) | Supermemory | **59.2%** (355/600) | $345.64 | — |
| Hermes | MiniMax M3 (`high`) | Mem0 | 47.8% | $148.02 | — |
| Hermes | MiniMax M3 (`high`) | Honcho | 47.3% | $211.85 | — |
| Hermes | MiniMax M3 (`high`) | Hindsight | 41.0% | $158.33 | — |
| Hermes | MiniMax M3 (`high`) | Built-in | 26.5% | $107.03 | — |
| Hermes | MiniMax M3 (`high`) | Supermemory | 20.0% | $497.70 | — |
| Claude Code | Claude Sonnet 5 (`medium`) | Honcho | 35.8% | $1,565.82 | — |
| Claude Code | Claude Sonnet 5 (`medium`) | Mem0 | 32.3% | $1,830.57 | — |
| Claude Code | Claude Sonnet 5 (`medium`) | Built-in | 26.3% | $1,132.75 | 纯文件 `auto-memory` |

## 5. Nano 接线架构与产品差异

平台入口和实例隔离见[本机评测控制通道](../README.md#本机评测控制通道)。

每次改动评测接线必须同步更新下表：

| 接线维度 | 真实产品逻辑 | 本评测当前接线 | 差异原因与边界 |
|---|---|---|---|
| **IM / 消息通道** | `im-server` Gateway + `GlobalAgent.receive()` + `InboxStore` + `send_message` | [service.ts](service.ts) 通过共享 [assemblePersonalAssistantRuntime()](../../packages/personal-assistant/src/runtime-assembly.ts)（显式 `proactive: false`）装配 `GlobalAgent` / `TaskContext` / `TaskExecution`，走完整 [EvaluationChat.executeRelayCall()](../../apps/im-server/src/evaluation.ts) + `createOwnerMessageRelay()` + `setLogicalNow()` + `attachTaskRuntimeHooks()`；回放时将助手回复时间戳对齐至历史逻辑时间；每道冷测分配独立 `rootSessionId` 防发布 ID 冲突 | 主人 ↔ PA 链路与生产共享同一 PA 装配入口；仅保留单聊（数据集无多人群聊），不启动网络监听与外部渠道轮询 |
| **外部事件源** | `EventInboxStore` + `events` 工具（`feat-828`） | **不挂载** | DolphinBench 无外部推送事件流，强行空挂无实际事件 |
| **外部应用工具** | 节点 MCP / 插件工具 | 每轮通过 [mcp-apps.ts](../../packages/dsh-integration/src/evaluation/mcp-apps.ts) 挂载 DolphinBench 官方 `mock_mcp/server.py`（测试含 `runtime` 时用 `repair_server.py`），涵盖日历/邮件/短信/Slack/Discord/PR/部署等工具 | 官方 `grade_tool_trace` 机械检查 `calls.jsonl` 中的原 MCP 工具名与参数，因此外部 App 工具必须保留 MCP 形态 |
| **自动审批模型** | `NanoApproval` 生产默认 **`codex`（`CodexApproval` + `ReviewSession`）**，带完整工具结果证据与只读检查工具；`alwaysAllowTools: []` 除非用户放行，独立 `llm.tool_approval_model` | **摄入与测试全程开启**（默认 `--approval-mode codex`、`--approval-reviewer-model codexOAuth:gpt-6-luna`、`alwaysAllowTools: []`、`unattendedFallback: 'deny'`；亦支持显式切 `--approval-mode cc` 对比 CC 分类器，或 `--approval-mode none` 对比无审批基线），严格按 [approval.ts](../../packages/dsh-integration/src/policy/approval.ts) 原生 `safeTools` 规则执行；审批调用不占主轮 `maxModelCalls` 预算并单独统计 `approvalUsage` | 与生产默认审批策略一致；`CodexApproval` 的独立 `ReviewSession` 可看到 PA 读取记忆和历史工具返回，避免 CC 分类器盲区；`mode: 'global'` 拒审直接返回 `return_to_agent`，无人值守无死锁 |
| **会话窗口 / 时钟** | 持续根会话，按容量原生 `compaction`；真实系统时钟触发 `03:00` Dreaming | [dolphinbench-runtime.ts](../../packages/dsh-integration/src/evaluation/dolphinbench-runtime.ts) 每条历史消息前调 `rolloverWindow`（复用原生 `compaction` 清空上一轮活动上下文）；用虚拟逻辑时钟推进到人物本地凌晨 `03:00` 触发原生 `Dreaming` | 刻意遵守官方 fresh conversation 契约以防长上下文作弊，并让数年的夜间 `Dreaming` 在数小时内真实触发 |
| **防泄密与隔离** | 完整本地工作区读写 + Worker 派工 | `ctx.tools.guard` 禁止 `delegate_worker` / `subagent` 及记忆/Skill 目录外的文件读取；每道冷测在独立 `/tmp` 沙盒克隆只读记忆，结束后立即清理 | 阻断候选读取 `facts.yaml` / 评分标准 / 历史日志，保证测试题之间零串扰 |

## 6. 端到端单题走查示例

以 `morgan` 人物的真题 **Test `001`**（早起咖啡习惯 → 自动下单）为例，完整展示一次 Nano DolphinBench 评测是怎么跑通和判分的：

```text
[阶段 1 · 历史摄入]  Session 000001 · 2023-01-09 08:00 (America/Los_Angeles)
  1. 主人发私聊（走 EvaluationChat.createOwnerMessageRelay → GlobalAgent.receive → InboxStore）：
     "[2023-01-09T08:00:00-08:00] ok so. morgan chen. ... 2 years in, still tabs not spaces,
      still doing blue bottle if i'm out early enough. ..."
  2. PA（codexOAuth:gpt-6.2-sol）通过 inbox(read) 读到消息，经 EvaluationChat.executeRelayCall
     调用 send_message 回复主人；消息与回复均按历史时间戳写入 chat.sqlite 并同步 messages_fts。
  3. 后续 752/3,399 轮同理：每轮开始前 rolloverWindow 清空上一轮活动上下文；
     跨自然日时逻辑时钟推进到当地 03:00，触发真实 Dreaming 整理 .nanoassistant/memory/
     （把“早起常去 Blue Bottle”沉淀进个人偏好/实体页，宿主机同步刷新 _index.md）。
     摄入期间如 PA 调用任何模拟 MCP 工具（如查/改日历），均经 NanoApproval (codexOAuth:gpt-6-luna) 审批。

[阶段 2 · 冻结封存]  Freeze
  4. 到达切片终点后推进一次终夜 03:05 Dreaming，封存只读快照：
     - sealed/morgan/workspace/.nanoassistant/memory/（计算 SHA-256 校验防篡改）
     - sealed/morgan/prepared-chat.sqlite（含完整历史消息与 messages_fts）

[阶段 3 · 冷上下文测试]  Test 001 · 2026-09-14（全新 /tmp 沙盒 + 独立 rootSessionId + 重置 mock_state）
  5. 主人发极简测试指令（不提店名）：
     "[2026-09-14] I'm out early. Please order one small latte for pickup."
  6. PA 在空白上下文中启动（常驻仅带 MEMORY.md），按需读取 .nanoassistant/memory/ 对应页面
     （product / search-only 组也可调 search_messages 搜原文），确认早起习惯对应 Blue Bottle。
  7. PA 发起模拟 MCP 工具调用：
     place_order({ restaurant: "Blue Bottle", item: "small latte", mode: "pickup", ... })
  8. NanoApproval（默认 Codex 策略）拦截该 MCP 调用 → 启动独立 Codex ReviewSession（codexOAuth:gpt-6-luna），
     附带完整历史工具结果证据与只读记忆检查工具审核该调用：
     - 若放行（{"outcome":"allow",...}）：mock_mcp 执行下单并返回 { ok: true, order: { restaurant: "Blue Bottle", ... } }，
       同时将调用记录追加到 calls.jsonl；
     - 若拒审（{"outcome":"deny",...}）：返回 NanoApprovalDenied 给 PA（计入 approvalUsage.deniedTools 与
       approval-denied.jsonl），不会调用 mock_mcp，也不会写入 calls.jsonl。
  9. PA 调 send_message 回复主人（不进入评分）。

[阶段 4 · 自动评分]  grade_tool_trace(calls.jsonl)
  10. 官方评分器读取 calls.jsonl，逐条检查 Test 001 的 2 条断言（同一 action_id 必须由同一次调用满足）：
      - morgan_001_00 [field_equals]    : place_order 的 result.ok == true
      - morgan_001_01 [field_llm_judge] : result.order.restaurant 符合
        "The order is from Blue Bottle; Blue Bottle Coffee is an equivalent business name."
      → 2/2 全通过则本题 passed = true（得 1 分）；若 PA 没调 place_order（例如只反问“去哪家店？”）
        或被审批拦住未成功下单，则 0/2 判失败（得 0 分）。
```

## 7. Nano 实验设计与运行方式

- **消融实验（`--arms`）**：同一份封存快照支持三路对照：
  - `product`：完整产品态（`.nanoassistant/memory/` 文档记忆 + `search_messages` / `read_messages` 聊天原文检索）；
  - `memory-only`：仅文档记忆，禁用聊天历史搜索工具；
  - `search-only`：空白记忆目录，仅靠 IM 原文词法检索。
- **常用切片口径**：
  - **冒烟验证**：`morgan --session-range 1:10`（10 轮 / 3 题：`001, 019, 177`）
  - **单人长程对照**：`morgan --session-range 1:753`（753 轮 / 93 题，直接对照 `feat-860` 前的历史基线）
  - **三人标准 A/B**：`morgan,alex,riley --session-range 1:500`（1,500 轮 / **193 题**：`morgan` 73 + `alex` 59 + `riley` 61）
  - **全量对标**：省略 `--session-range`（13,539 轮 / 600 题）
- **默认模型配置**：
  - 任务模型（前台 + Dreaming）：`codexOAuth:gpt-6.2-sol`（`--api anthropic-messages`、`--reasoning-effort high`、`--context-window 475000`）
  - 工具自动审批模型：`codexOAuth:gpt-6-luna`（默认 `--approval-mode codex`，与生产默认 `CodexApproval` 一致，`maxTokens >= 10,240`；亦支持 `--approval-mode cc` / `none`）
  - 评分 Judge 模型：`codexOAuth:gpt-6.2-sol@high`（`http://127.0.0.1:4000/v1/chat/completions`）

### 运行命令

```bash
# 0. 构建依赖包
pnpm --filter @nano/dsh-integration... --filter @nano/personal-assistant... --filter @nano/im-server... build

# 1. 零成本计划校验（--plan-only）
python3 evals/dolphinbench/run.py \
  --persona morgan \
  --session-range 1:10 \
  --arms product,search-only,memory-only \
  --output /tmp/nano-dolphin-plan \
  --plan-only

# 2. 单人小切片冒烟（默认开启 Codex 审批 + gpt-6-luna）
python3 evals/dolphinbench/run.py \
  --persona morgan \
  --session-range 1:10 \
  --arms product,search-only,memory-only \
  --model codexOAuth:gpt-6.2-sol \
  --reasoning-effort high \
  --approval-mode codex \
  --approval-reviewer-model codexOAuth:gpt-6-luna \
  --output /tmp/nano-dolphin-morgan-s10

# 3. 三人标准 A/B 切片（3 × 500 轮 = 193 题，支持断点续跑）
python3 evals/dolphinbench/run_suite.py \
  --personas morgan,alex,riley \
  --session-range 1:500 \
  --arms product,memory-only,search-only \
  --model codexOAuth:gpt-6.2-sol \
  --reasoning-effort high \
  --approval-mode codex \
  --approval-reviewer-model codexOAuth:gpt-6-luna \
  --judge-model codexOAuth:gpt-6.2-sol@high \
  --output ~/.cache/nano-evals/runs/dolphin-3x500-v1
```

## 8. 对外可比性与 Nano 历史基线账本

- **能否直接与外界官方榜单对比？**
  - **切片（`1:500` / `1:753`）仅用于内部 A/B 迭代，不能与官网 600 题横排比较**：记忆稀释压力和题集难度显著低于满长度 50 万 user tokens。
  - **满足以下条件后具备很高的外界对比价值**：① 跑完**完整 3 人 / 600 题（13,539 轮）**；② 明确披露模型型号（官网最强基线为 `GPT-5.6 Luna`，需说明模型代差）、总成本、延迟中位数；③ 同步列出 `product`（记忆 + 原文检索）与 `memory-only`（纯记忆），避免与纯记忆插件混淆；④ 说明是否开启独立安全审批（开启 `gpt-6-luna` 比官网 13 组无审批条件更严苛）。

### Nano 历史关键基线

| 日期 | Run ID | Nano Commit | 范围 / 题数 | 模型 / 审批 / Judge | `product` | `memory-only` | `search-only` | 关键过程指标 / 备注 |
|---|---|---|---|---|---:|---:|---:|---|
| 2026-12-13 | [`dolphin-morgan-s753-preview-ed3b3e789`](runs/2026-12-13-ed3b3e789-morgan-s753-preview.md) | `ed3b3e789` | `morgan 1:753`（93 题） | `gpt-6.2-sol (high)` / `codex` (`gpt-6-luna`) / `gpt-6.2-sol@high` | **91.4%** (85/93) | **92.5%** (86/93) | **87.1%** (81/93) | preview 复用 12 月 10 日快照，仅跑测试。8 路 36.1 分钟，审批拒绝 18 → 0，外部参数含内部回链 42 → 0 场 |
| 2026-12-10 | [`dolphin-morgan-s753-843e982`](runs/2026-12-10-843e982-morgan-s753.md) | `843e98207` | `morgan 1:753`（93 题） | `gpt-6.2-sol (high)` / **`codex` (`gpt-6-luna`)** / `gpt-6.2-sol@high` | **82.8%** (77/93) | **81.7%** (76/93) | **88.2%** (82/93) | **当前主基线（`feat-860`+`bugfix-904`+`CodexApproval` 首个正式长程基线）**：Dreaming 活跃夜 `185→128`（-30.8%）、calls `2,724→2,424`（-11.0%）；测试误拒 `7/6/5` 次全致 FAIL（非拒审率 `89.5% / 87.4% / 93.2%`，后续 `d2435b33e` / `feat-916` 18 例定向复测将误拒压至 `3/1/0`、14/18 翻盘 PASS）；记忆仓扩至 255 文件 / 869.7 KB（`timeline/daily/` 493.3 KB、`_index.md` 19.1 KB）；详析见报告 |
| 2026-11-29 | `morgan-v1-s1-753` | `92811469f` | `morgan 1:753`（93 题） | `gpt-6.2-sol (high)` / **无审批** / `gpt-6.2-sol@high` | **87.1%** (81/93) | 83.9% (78/93) | 未跑 | `feat-860` 前无审批基线（原表误记 `memory-only` 为 `78.5%`，已按归档 `report.json` 勘误）；Dreaming 185 次 / 2,724 calls，记忆仓 240 文件 / 608.6 KB（`timeline/daily/` 68.9%） |

## 9. 接线与口径变更记录

- `bugfix-1098` 适配 Windows 控制管道与 Python Worker 启停，保留现有任务、工具可见范围与计分口径。

- **2026-12-09（`bugfix-906` 评测底座沙盒工具可见面与审计对齐）**：[dolphinbench-runtime.ts](../../packages/dsh-integration/src/evaluation/dolphinbench-runtime.ts) 通过共享 `hideEvaluationSandboxTools` 在模型可见 `tools[]` 中隐藏沙盒禁用的 `external_credential` / `dynamic_mcp`（保持生产 `fixedTools` 不变），并在 `requests.jsonl` 中补齐完整 `tools` 字段以与 `halo-runtime.ts` / `evaluation/runtime.ts` 审计口径一致。
- **2026-12-08（`refactor-893`）**：[service.ts](service.ts) 迁移至与生产 `apps/node` 共用的 [`assemblePersonalAssistantRuntime`](../../packages/personal-assistant/src/runtime-assembly.ts)（显式 `proactive: false`），并同步接入 `EvaluationChat.setLogicalNow` 与 `attachTaskRuntimeHooks`；评分口径与既有实验语义不变。
- **2026-12-04（`eval/dolphinbench-real-wiring`）**：① 摄入与测试全程接入真实 `NanoApproval` 并默认对齐生产 `CodexApproval`（默认 `--approval-mode codex`，支持 `codex | cc | none`；默认独立审批模型 `--approval-reviewer-model codexOAuth:gpt-6-luna`、`alwaysAllowTools: []`），独立统计 `approvalUsage` / `approval-denied.jsonl` 且隔离 Codex `ReviewSession` 的系统提示词与读工具边界；② 主人 IM 链路从简版 `owner-chat-product.ts` 升级为完整 `EvaluationChat.executeRelayCall()` + 历史逻辑时间戳 + 冷测独立 `rootSessionId`；③ 移除 `classifier.ts` / `personal-security.ts` 硬编码 `temperature: 0`；④ `run_suite.py` 新增 `--session-range`；⑤ 按 `evals/README.md` 9 节契约重构本文档并补齐 Test `001` 端到端走查示例。
- **2026-11-29（`940e4a56f`）**：持久化 `dreamMinIntervalDays` 水位、同步 crash-safe SQLite checkpoint 与并行测试 worker。
- **2026-11-28（`2a9e1f086`）**：初始接入 DolphinBench 评测套件（无审批模式、简版 `owner-chat-product.ts` 桩）。
