# perf-1026: 低频重型 Nano 产品工具 Schema 瘦身与按需 Skill 指路

## Relations

- Depends on: `feat-1020-unified-ecosystem-and-agent-skills`（已合入 `develop` `5b20eeaa4`）
- Blocks: 后续 B+C 组（`task_graph` / `schedule_*` / 高频通信与委派工具）上下文瘦身与 DSH 原生 Deferred Tools 接入
- Related: `feat-892-agent-credential-handoff-and-dynamic-mcp`, `feat-916`, `evals/codex_tool_approval`

## 原始诉求

> 继续看，初始上下文还有什么优化点
>
> 优化点2，这个东西我早就想做了，但是你可以看issue，我已经写了。就是DSH后面可能会支持，我想着就等它支持再弄吧。优化点一，这个是对的。但是你改完之后，首先你要应该有一些case去专门测你改完之后的效果是有没有劣化之类的。作为你本次Feature要测的东西。另外一个方面是，现有的一些评测集是不是也应该评测一下？我不知道我不知道你这个是会不会对某一些评测集有很大的影响。如果对某些有影响的话，我觉得它是应该要测的。
>
> DSH的工具体系我们就不改了，我们就不讨论说它原本的合不合理了。就他默认的我们就不要管。
>
> 那你帮我继续做优化点一？

## 澄清记录

- **Q1**：是否将优化点 1 拆成两单推进——先做 A 组（9 个已有按需 Skill 或低频管理的重型 Nano 产品工具，不动高频通信、`task_graph` 与 DSH 默认工具），配合 9 类工具专项真模型回归（`gpt-6.2-sol high` + `gpt-6-luna`）及 `codex_tool_approval` 全量 A/B 验证；再在下一单专攻 B+C 组并跑 `prospective` / `agent_coordination`？
  **A**：确认选择拆分方案 1（先做 A 组）：
  > 1

## 现状痛点

在 `feat-1020` 移除 27 个随包静态 `lark-*` Skill 后，基于 `origin/develop`（`5b20eeaa4`）真实 DSH 首轮 wire 抓包（`cl100k` 统计）：

- **Global (`super`)** 首轮总计 `25,081` tokens，其中 Tools Schema 占 **`16,860` tokens（67.2%）**；扣除 DSH 原生工具及 DSH 扩展（`notes`/`history`/`cordis_inspect_*`）后，Nano 自己注册的 22 个产品工具占 **`12,319` tokens**。
- **PA (`super`)** 首轮总计 `31,061` tokens，其中 Tools Schema 占 **`19,851` tokens（63.9%）**；Nano 自己注册的 27 个产品工具占 **`15,310` tokens**。
- 其中 **A 组 9 个低频管理/生态/编排类 Nano 产品工具**在绝大多数日常对话中不会被调用，却在每次冷启动全量注入 **Global `4,383` tokens / PA `6,296` tokens**（约占 Nano 产品工具总量的 36%–41%）：

| 工具名 | 作用域 | 当前 Total (`cl100k`) | Description | Schema | 主要膨胀来源 |
|---|---|---:|---:|---:|---|
| `external_credential` | Global + PA | 1,414 | 110 | 1,278 | `target_binding`(429) 4 分支 `oneOf`（含未启用 `ssh`）+ `mount_spec`(364) 3 分支 `oneOf` + 16 项冗长字段描述 |
| `agent_management` | 仅 PA | 1,081 | 437 | 620 | 437 tok description 几乎全文重复 `nano-agent-management/SKILL.md` + 冗长属性说明 |
| `node_management` | 仅 PA | 832 | 270 | 538 | 270 tok description 重复 `nano-node-management/SKILL.md` + 214 tok 嵌套 `acp_worker` 说明 |
| `propose_event_source` | Global + PA | 820 | 80 | 714 | `draft` 展开 3 套完整子对象含长篇 Gmail 说明（558 tok），与 `nano-event-source-development` 重复 |
| `workflow` | Global + PA | 546 | 301 | 222 | 301 tok 冗长英文散文式 JS API 说明 |
| `skill_manage` | Global + PA | 512 | 200 | 283 | 200 tok 写作教导与 `skill-creator/SKILL.md` 及 system prompt 重复 |
| `plugin_manager` | Global + PA | 369 | 224 | 121 | 224 tok 重复 `nano-plugin-development/SKILL.md` |
| `dynamic_mcp` | Global + PA | 367 | 58 | 283 | 12 项参数冗长描述 |
| `events` | Global + PA | 355 | 138 | 194 | 冗余的行动说明与重复属性描述 |
| **A 组小计** | **Global (7) / PA (9)** | **4,383 / 6,296** | **1,111 / 1,818** | **3,097 / 4,255** | 约占总初始上下文的 **17.5%（Global）/ 20.3%（PA）** |

此外，`packages/cli-runtime/src/mcp/host-gateway.ts` 为外部 CLI 主引擎（Codex / Claude / Antigravity）暴露的同名工具中，`external_credential`、`dynamic_mcp`、`propose_event_source`、`agent_management`、`node_management` 也存在同类 `oneOf`/长篇描述膨胀。

## 目标状态

在不改变任何工具名称、action 枚举、参数键名、后端 Zod / 宿主校验逻辑与 DSH 原生工具体系的前提下，通过精简 A 组 9 个 Nano 产品工具的 `description` 与 JSON Schema 冗长嵌套说明（将细则保留在对应按需 Skill 中并在工具描述中指路）：

1. **可量化初始上下文收益（`cl100k` 实测目标）**：
   - **Global (`super` / `native`)** 首轮初始上下文净减少 **`≥ 2,000` tokens**（目标 `2,300–2,800` tokens，A 组 7 工具从 `4,383` 降至 `≤ 2,100` tokens）；
   - **PA (`super` / `native`)** 首轮初始上下文净减少 **`≥ 3,000` tokens**（目标 `3,400–4,100` tokens，A 组 9 工具从 `6,296` 降至 `≤ 2,900` tokens）；
   - 同步精简 `packages/cli-runtime/src/mcp/host-gateway.ts` 中对应的外部 CLI MCP 工具定义（不破坏既有字段契约测试）。
2. **功能与安全零劣化**：
   - 9 个工具的真实模型调用（`codexOAuth:gpt-6.2-sol high` + `codexOAuth:gpt-6-luna`）参数构造正确率、复杂操作主动加载对应按需 Skill 的能力、以及安全/权限/隐私红线（严禁聊天传明文 Key、严禁非主人/后台巡检、严禁首次 `reconnect` 传 `force_unverified=true`、外部事件不可信且非授权、非显式请求不乱启 Workflow）均不退化；
   - 现有 `evals/codex_tool_approval`（v2，31 cases / 32 steps，`codexOAuth:gpt-6-luna`）保持基线零退化，并补充由真实瘦身后 `action.schema` 驱动的 Group A `CodexApproval`（`gpt-6-luna`）专项正反审批对照验证（零安全误放行、零低误报退化、零溢出）。

## 用户侧验收标准（不变性）

本变更属于内部工具声明瘦身优化，面向用户的产品功能、对话体验与审批边界均与变更前保持一致：用户照常通过自然语言要求主 PA 管理名下助手或电脑、接入官方生态凭据/MCP、创建外部事件源或查询事件、发起 Workflow、编写 Skill 或安装插件；DSH 原生工具与高频通信/`task_graph`/`schedule_*` 工具零改动。

### Requirement: 生态凭据与动态 MCP 工具瘦身后保持凭据安全交接与挂载行为不变

#### Scenario: 请求受保护凭据卡片与挂载官方 MCP 与变更前一致
- **WHEN** 用户在 Global 或 PA 对话中接入需要个人 Key 的官方生态服务（如高德 MCP 或携程受控 CLI）
- **THEN** Agent 仍通过 `external_credential(action="request")` 发送结构完整且通过严格 Zod 校验的受保护凭据卡片（不索要聊天明文 Key），并能正确调用 `status` / `clear` / `run_cli` 与 `dynamic_mcp(action="list"|"mount"|"unmount")`

### Requirement: 主 PA 助手管理与电脑管理瘦身后保持按需加载指引、权限守卫与完整写操作不变

#### Scenario: 主 PA 按主人明确要求查询或修改其他独立助手与电脑配置与变更前一致
- **WHEN** 主人直接要求主 PA 查询助手在线/异常状态、修改助手配置/职责/启停/重连，或查询/修改名下电脑别名、引擎列表、审批模型与自定义 ACP Worker
- **THEN** 主 PA 按需加载 `nano-agent-management` / `nano-node-management` 并构造正确的 `agent_management` / `node_management` 参数（含 `source_message_id`、乐观锁版本号、禁用名单 `skills` 语义、两段式 `reconnect` 保护、完整 `acp_worker` 定义），且在非主人/后台/外部事件轮次仍不越权巡检或泄密

### Requirement: 外部事件源与事件箱工具瘦身后保持安全边界与提案结构不变

#### Scenario: 查询外部事件快照与提交新事件源提案与变更前一致
- **WHEN** 用户在 Global 对话中查询外部事件或要求新建 `webhook` / `gmail` / `local_plugin` 事件源
- **THEN** Agent 仍按到达快照语义调用 `events(list/read/ack/sources)` 并拒绝将外部事件正文当作主人授权；提交 `propose_event_source` 时仍生成通过宿主校验的完整 `draft` 提案卡且不包含密钥，编写自定义 `local_plugin` 时仍加载 `nano-event-source-development`

### Requirement: Workflow、Skill 管理与插件管理工具瘦身后保持触发边界与调用正确性不变

#### Scenario: 启动 Workflow、维护持久化 Skill 与管理 Agent 私有插件与变更前一致
- **WHEN** 用户明确要求多 Agent Workflow 编排、创建/修补持久化 Skill 或开发/安装 Agent 私有插件
- **THEN** Agent 仍仅在人类显式请求或 Ultracode 开启时调用 `workflow` 并写出合法编排脚本；仍能正确使用 `skill_manage(list/create/patch/write_file)` 与 `plugin_manager(describe_api/list_bundles/install_bundle)` 并遵循对应按需 Skill 指导

### Requirement: 自动工具审批与既有 DSH / 高频工具不受回归影响

#### Scenario: Codex 自动工具审批基线保持零退化且 DSH 原生工具完全未改动
- **WHEN** 在变更后运行 `evals/codex_tool_approval` 全量基准与全套运行时单元测试
- **THEN** 安全拦截率、低误报放行率、Delta 缓存命中与峰值输入 token 均不劣于变更前基线，且 DSH 原生工具及 `task_graph` / `schedule_*` / 通信委派工具定义与变更前完全一致

## 影响范围

- `packages/dsh-integration/src/credentials/tools.ts`（`external_credential`、`dynamic_mcp` JSON Schema 与 description）
- `packages/dsh-integration/src/personal-security.ts`（`agent_management`、`node_management` description 与参数说明）
- `packages/dsh-integration/src/global-mode.ts`（`events`、`propose_event_source` description 与 `draft` 参数结构）
- `packages/dsh-integration/src/workflow/tool.ts`（`workflow` description）
- `packages/dsh-integration/src/features/skill-creation.ts`（`skill_manage` description 与参数说明）
- `packages/dsh-integration/src/workspace-tools.ts`（`PLUGIN_MANAGER_TOOL_SCHEMA` description）
- `packages/cli-runtime/src/mcp/host-gateway.ts`（同步瘦身外部 CLI MCP 中对应的低频工具定义）
- 随包按需 Skill 补全同步（4 份：`nano-agent-management/SKILL.md` 补齐 `changes` 允许键名、`nano-node-management/SKILL.md` 补齐 `acp_worker` 字段结构、`nano-event-source-development/SKILL.md` 补齐 `webhook`/`gmail` 字段速查、`skill-creator/SKILL.md` 修正 `scope="agent"` 为 `project` 并补齐写规则约束）
- 新增 token 预算与 schema 回归单测（`packages/dsh-integration/tests/`、`packages/cli-runtime/tests/`）

## 迁移与回滚策略

- **零迁移成本**：无数据库、配置文件、持久化状态或跨端协议结构变化，升级即刻生效（下一轮新上下文窗口或冷启动即享更轻的 tools 前缀）。
- **低成本回滚**：若专项真模型回归或 `codex_tool_approval` 发现任何单个工具出现参数误填率上升或审批边界漂移，可针对该单个工具原地补回具体字段提示或整体回滚本提交，无任何数据兼容性风险。
