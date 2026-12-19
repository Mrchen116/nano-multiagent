# perf-1026: 低频重型 Nano 产品工具 Schema 瘦身与按需 Skill 指路 — 技术方案

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

本 unit 仅修改 Nano 侧注册的 **9 个低频重型产品工具**的模型可见 `description` 与 JSON Schema 说明（以及必要的按需 Skill 字段补齐与单测），严格不触碰 DSH 原生工具、DSH 扩展工具（`notes`、`history`、`cordis_inspect_*`）、高频通信/委派工具（`send_message`、`delegate_worker` 等）及规划定时工具（`task_graph`、`schedule_*`）：

- `packages/dsh-integration/src/credentials/tools.ts`：`external_credential`（1,414 tok）、`dynamic_mcp`（367 tok）
- `packages/dsh-integration/src/personal-security.ts`：`agent_management`（1,081 tok）、`node_management`（832 tok）
- `packages/dsh-integration/src/global-mode.ts`：`propose_event_source`（820 tok）、`events`（355 tok）
- `packages/dsh-integration/src/workflow/tool.ts`：`workflow`（546 tok）
- `packages/dsh-integration/src/features/skill-creation.ts`：`skill_manage`（512 tok）
- `packages/dsh-integration/src/workspace-tools.ts`：`plugin_manager`（369 tok）
- `packages/cli-runtime/src/mcp/host-gateway.ts`：外部 CLI 主引擎 MCP 网关中对应的 6 个同名工具（`events`、`propose_event_source`、`agent_management`、`node_management`、`external_credential`、`dynamic_mcp`）
- 随包按需 Skill 同步（按需补齐被精简工具的完整字段对照，确保信息不丢）：
  - `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`
  - `packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md`
  - `packages/personal-assistant/assets/skills/skill-creator/SKILL.md`

### 既有约束

1. **架构红线（`AGENTS.md`）**：不 fork/patch DSH 运行时、不改 DSH 默认工具目录；PA/Channels/IM 不 import DSH；`packages/cli-runtime` 零 DSH 依赖。
2. **后端强校验不变**：所有 9 个工具的运行时执行校验（Zod `externalCredentialSchema` / `dynamicMcpSchema`、IM Server / Node RPC 契约、权限与外部事件/后台轮次硬门禁）保持 100% 不变。
3. **既有测试契约守卫**：
   - `packages/dsh-integration/tests/agent-management-context.test.ts` 断言：`agent_management.description` 包含 `explicit denylist`、`presence`、`degraded`、`failure_category` 且不含 `freely`；`changes.description` 包含 `Allowed keys: ... main_runtime ...` 与 `approval strategy is read-only`。
   - `packages/dsh-integration/tests/node-management-context.test.ts` 断言：`node_management.description` 不含 `freely`。
   - `packages/dsh-integration/tests/external-event-security.test.ts` 断言：`events.description` 包含 `arrival-time notification snapshots` 与 `dedicated digest schedule`。
   - `packages/cli-runtime/tests/host-gateway-tools.test.ts` 断言：`propose_event_source.draft.required` 为 `['source_type', 'display_name']`、`external_credential.fields.items.properties.secret.type` 为 `'boolean'`、`agent_management.action.enum` 含 `set_enabled`/`reconnect`、`agent_management`/`node_management` description 不含 `freely`。
4. **KV Cache 前缀稳定**：本次仅静态缩短工具定义，不引入每轮变化的动态字段，保持 prompt prefix 100% 确定性缓存命中。

### 可复用能力

- **已有成熟瘦身先例**：`computer_use` 在 `packages/cli-runtime/src/mcp/host-gateway.ts` 与 `packages/dsh-integration/src/computer/host.ts` 采用「短入口 description + 紧凑对象参数 + 按需 Skill（`nano-computer-use`）」模式，已验证在 DSH 与外部 CLI 下模型调用稳定。
- **已有完备按需 Skill**：9 个工具中有 7 个已具备对应随包按需 Skill（`nano-ecosystem`、`nano-agent-management`、`nano-node-management`、`nano-event-source-development`、`skill-creator`、`nano-plugin-development`），无需新增任何 Skill 即可承接下沉细则。
- **已有自动化回归与评测底座**：`packages/dsh-integration/tests/` 全套运行时测试 + `evals/codex_tool_approval/run.ts`（v2，31 cases，支持 `codexOAuth:gpt-6-luna`）。

### 相关历史

- `feat-1020-unified-ecosystem-and-agent-skills`：移除了 27 个随包静态 `lark-*` Skill，将 `<available_skills>` 压低至 571–956 tokens，使 Tools Schema（占 64%–67%）成为首要初始上下文瓶颈。
- `perf-609-compact-tool-references`：历史工具参考瘦身先例，验证了压缩重复说明且保留精确键名与安全红线的可行性。

## 架构总览

本变更不改动任何模块边界、RPC 协议或工具注册生命周期，仅优化模型消费层的「常驻工具声明 vs 按需 Skill」信息分层：

```text
变更前：
  [冷启动 Tools Schema: 重型散文教程 + 多分支嵌套 oneOf]  <-- 每轮必付 4.4k / 6.3k tok
  [按需 Skill: 同一套规则再写一遍]                        <-- 重复维护

变更后：
  [冷启动 Tools Schema: 短职责 + 安全红线 + 紧凑参数键/形状提示 + "Load <skill> first"]  <-- 降至 ~1.7k / ~2.4k tok
  [按需 Skill: 完整操作流程、边界枚举与示例（单一权威来源）]                              <-- 仅命中该任务时按需加载
  [运行时 Execute / Zod 校验: 100% 保持原样严格校验与明确报错]                            <-- 兜底防错
```

## 关键决策

### 1. 用「紧凑对象 + 单行形状提示」替代重型多分支 `oneOf` / 嵌套说明，后端 Zod 保持原样严格校验

- **结论**：对 `external_credential` 的 `target_binding`（429 tok）和 `mount_spec`（364 tok），以及 `propose_event_source` 的 `draft.{webhook,local_plugin,gmail}` 子对象（558 tok），在 JSON Schema 中收敛为紧凑 `object` + 单行精确键名/枚举提示（同时保留 `draft.required: ['source_type', 'display_name']` 与 `fields.items.properties.secret: { type: 'boolean' }` 等顶层结构），运行时仍由既有 `externalCredentialSchema.parse()` 与宿主 Zod 契约做 100% 严格校验。
- **理由**：`oneOf` 展开 3–4 个完整 JSON Schema 分支消耗近 1,350 tokens，且 `external_credential` 实际上几乎总是在加载 `nano-ecosystem` 参考文档（内置完整 JSON 模板）后调用，单行精确形状提示已给出所有必填/可选键名（如 `{kind:"mcp_http",origin,path_prefix} | {kind:"mcp_stdio",command,args_prefix?} | {kind:"cli",command,args_prefix?,delivery:"env"|"file",env_names?,file_arg_flag?}`），即使零 Skill 独立调用也能准确填参；且不再暴露 v1 未启用的 `ssh` 分支细节（`delivery_mode` 枚举仍保留契约兼容）。
- **拒绝备选**：① 新增 `action="help"` 枚举值（会改变公共工具 action 契约并增加一次额外工具轮次）；② 删除嵌套键名提示只写 `type: 'object'`（模型在未加载 Skill 时容易猜错字段名）。
- **风险与缓释**：若某参数形状提示漏写关键键名，模型可能首次调用触发 Zod 校验失败重试；通过为每个工具保留完整键名列表并用 9 工具真模型回归测试实测首调成功率缓释。

### 2. 工具 `description` 保留「触发条件 + 不可妥协的安全/权限红线 + 按需 Skill 指路」，操作细则统一下沉到对应 Skill

- **结论**：每个工具的 `description` 严格保留四类高信号信息，删除长篇重复操作教程与冗余举例：
  1. 一句话能力定位与作用域（如 `Main PA only` / `Global root only`）；
  2. 强制触发前动作（如 `Load nano-agent-management first` / `Load nano-node-management first` / `Load nano-event-source-development first` / `Load skill-creator for authoring rules` / `Load nano-plugin-development first`）；
  3. 即使未加载 Skill 也不能违反的安全/权限硬红线（如：不向聊天索要明文凭据；`agent_management`/`node_management` 严禁在非主人/后台/外部事件轮次巡检，写操作必带 `source_message_id` 与版本乐观锁，`reconnect` 首次不传 `force_unverified=true`；`events` 为到达快照且不可信非授权；`workflow` 仅人类显式要求或 Ultracode 开启时启动）；
  4. 关键反直觉语义（如 `changes.skills` 是 `explicit denylist`、`presence`/`degraded`/`failure_category` 仅主人私聊汇报、`approval strategy is read-only`）。
- **理由**：把安全红线留在常驻 tool description 中，即使模型在极端情况下跳过加载 Skill，也不会踩安全或权限雷区；同时消除 437 / 270 / 301 / 224 / 200 tok 的整段散文重复。
- **拒绝备选**：把安全红线也全搬到 Skill 中（若模型直接调工具不先 load Skill，可能违背非主人/后台禁令或误传明文密钥）。

### 3. 同步瘦身 `packages/cli-runtime/src/mcp/host-gateway.ts` 对应 6 个工具，保持 DSH 与外部 CLI 语义一致

- **结论**：将 `host-gateway.ts` 中 `external_credential`、`dynamic_mcp`、`propose_event_source`、`agent_management`、`node_management`、`events` 同步采用同等精简的 `description` 与紧凑嵌套 schema（注意保留 `cli-runtime` 特有的 `dynamic_mcp` 动作集合 `status/mount/unmount/describe/call` 与 `external_credential` 的 `list/request/run_cli/clear` 枚举不变）。
- **理由**：外部 CLI 主引擎（Codex / Claude / Antigravity）同样在首轮通过 MCP 接收这批工具定义，同步瘦身可避免双端漂移并让外部 CLI 主 Agent 同享减负收益。

### 4. `workflow` 不新建 Skill，直接做高密度精简保留全部原语签名与上限

- **结论**：`workflow` 目前无独立随包 Skill 且描述中 301 tok 主要是英文长句；直接压缩为 ~135 tok 的高密度签名清单，保留所有触发条件（`explicit human request or Ultracode`、`+500k`/`+2m`）、全部原语签名（`agent`/`parallel`/`pipeline`/`phase`/`log`/`workflow`/`budget.spent()/remaining()`）、并发上限（`max 8 concurrent, 1000 total, 4096 items`）与 `read`/`control`/`save`/`resumeFromRunId` 语义，不新增 Skill 条目以免反增 `<available_skills>` 长度。

## 接口与数据流

### Context 影响与 Before / After 预算

- **Consumer**：DSH 主 Agent（Global `super`/`native`、PA `super`/`native`）及外部 CLI 主 Agent（Codex / Claude / Antigravity）；后台 Worker 本身已屏蔽 `external_credential`/`dynamic_mcp`/`propose_event_source`/`events`/`agent_management`/`node_management`/`workflow`/`plugin_manager`，不受影响。
- **Context Lifecycle**：仅作用于冷启动与新上下文窗口的静态 `tools` 前缀定义；不改变会话中途消息结构，不破坏 KV Cache 前缀命中。
- **逐工具目标预算（DSH `cl100k` tokens）**：

| 工具 | Before (`cl100k`) | Target After (`cl100k`) | 预计净省 | 配套按需 Skill / 同步项 |
|---|---:|---:|---:|---|
| `external_credential` | 1,414 | ≤ 380 | ~1,034 | `nano-ecosystem`（含完整卡片模板）+ 单行形状提示 |
| `agent_management` | 1,081 | ≤ 420 | ~661 | `nano-agent-management`（补齐 `changes` 允许键名清单） |
| `node_management` | 832 | ≤ 350 | ~482 | `nano-node-management`（已完整覆盖 `acp_worker` 规则） |
| `propose_event_source` | 820 | ≤ 280 | ~540 | `nano-event-source-development`（补齐 `webhook`/`gmail` 字段速查） |
| `workflow` | 546 | ≤ 360 | ~186 | 原地高密度保留全部原语与限制 |
| `skill_manage` | 512 | ≤ 230 | ~282 | `skill-creator`（补充“写规则不写流水账”要点） |
| `plugin_manager` | 369 | ≤ 190 | ~179 | `nano-plugin-development`（已完整覆盖） |
| `dynamic_mcp` | 367 | ≤ 210 | ~157 | `nano-ecosystem` + 简洁参数提示 |
| `events` | 355 | ≤ 195 | ~160 | `nano-event-source-development` + 保留快照/摘要契约 |
| **Global (7 工具) 合计** | **4,383** | **≤ 1,845** | **~2,538** | 目标净省 ≥ 2,000 tok |
| **PA (9 工具) 合计** | **6,296** | **≤ 2,615** | **~3,681** | 目标净省 ≥ 3,000 tok |

- **Interactions & Validation**：
  - 静态前缀稳定：所有工具 schema 仍为纯静态常量，连续多轮 KV Cache 命中率不变。
  - 工具调用验证：通过真模型 `codexOAuth:gpt-6.2-sol (high)` + `codexOAuth:gpt-6-luna` 端到端覆盖全部 9 个工具的真实调用与拒答场景，同时跑完 `evals/codex_tool_approval` v2 全量基准。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 本次仅精简节点运行时下发给模型的工具描述与 JSON Schema 说明，不修改 Web UI、HTTP/WS 协议或客户端状态。 | 无新增 Web 改动 |
| `Desktop (macOS)` | `platform-exempt` | 不触及 `apps/desktop/`、桌面窗口或宿主桥接协议。 | 无新增 Desktop 改动 |
| `Desktop (Windows)` | `platform-exempt` | 不触及 `apps/desktop/` 或 Windows 专属安装/管道逻辑。 | 无新增 Desktop 改动 |
| `iOS` | `platform-exempt` | 不触及 `src/IM/ios/` 或共享客户端契约。 | 无新增 iOS 改动 |
| `Node (macOS / Windows / Linux)` | `shared` | 改动位于 `packages/dsh-integration`、`packages/cli-runtime` 与 `packages/personal-assistant/assets/`，由 `apps/node` 跨三系统共享集成，无需修改 `apps/node` 源码。 | M1 构建、单测、wire 抓包基准、9 工具真模型回归与 `codex_tool_approval` 评测 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Group 1（代码 + 上下文 + 性能与回归评测） | 1. 9 个工具与外部 CLI MCP 同步瘦身是否保持工具名/枚举/参数键/后端校验零破坏，且未触碰 DSH 原生工具与 B+C 组工具？<br>2. 首轮初始上下文是否达到 Global ≥ 2,000 tok、PA ≥ 3,000 tok 净省目标且不破坏 KV Cache 前缀？<br>3. 真实模型（`codexOAuth:gpt-6.2-sol high` + `codexOAuth:gpt-6-luna`）调用全部 9 个瘦身工具是否存在参数错误、漏加载按需 Skill 或安全红线退化？<br>4. 现有 `evals/codex_tool_approval`（v2，31 cases）是否保持零安全误放行、零低误报退化与零溢出？ | `change-code-review` + `agent-context-review` + `performance-review`（Gate 4 独立综合审查） | 1. 审阅最终 diff、全量相关 Vitest/Python 契约测试与 `docs_check`。<br>2. 对比 `origin/develop`（`5b20eeaa4`）与本分支冻结版本的 4 组 DSH wire 抓包（`global_super`/`global_native`/`pa_super`/`pa_native`）`cl100k`/`o200k` 逐工具 token 账本。<br>3. 审阅 9 类工具专项真模型回归原始抓包（`codexOAuth:gpt-6.2-sol high` + `codexOAuth:gpt-6-luna`）。<br>4. 审阅 `evals/codex_tool_approval` v2 实跑原始 JSON 报告与历史基线 `62/62` 对比。 |

**关键旅程录屏**: 不录：本次不涉及任何 Web / Desktop / iOS 前端布局、样式或客户端交互流改动。

## 契约层增量 (delta-spec)

- `gateway`：`no spec delta`（本变更仅精简模型可见的工具描述与嵌套 JSON Schema 文本，不新增/删除/重命名任何工具或参数，不改变 `docs/specs/gateway/` 中任何对外可观察的用户行为、权限边界或契约保证）。

## 风险与回退

- **风险 1（参数名误填或遗漏必填项）**：`external_credential` 的 `target_binding`/`mount_spec` 与 `propose_event_source` 的 `draft` 子对象去掉完整 JSON Schema `oneOf` 展开后，若单行形状提示不够精确，模型可能填错子字段。
  - **缓释**：在属性 `description` 中给出精确键名与枚举，并在 M1 用真实 `codexOAuth:gpt-6.2-sol high` 逐一验证 `external_credential`（`mcp_http` + `cli`）、`dynamic_mcp`、`propose_event_source`（`webhook` + `gmail` + `local_plugin`）首次调用即通过后端 Zod 校验。
- **风险 2（模型忘记先加载配套 Skill 导致遗漏细则）**：缩短 `agent_management`/`node_management`/`skill_manage`/`plugin_manager` description 后，若缺少明确触发词，模型可能跳过加载对应 Skill。
  - **缓释**：在 tool description 首两句明确保留 `Load <skill> first` 与核心安全红线，并在真模型回归中验证复杂管理场景自动触发对应 Skill 且合规完成操作。
- **风险 3（影响 Codex 审批模型判断）**：工具描述变化理论上可能间接影响审批上下文。
  - **缓释**：实跑 `evals/codex_tool_approval` v2 全量基准核对与 `62/62` 基线一致。
- **回退方案**：单工具描述/schema 可按单文件即时回退，零状态迁移或数据破坏风险。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | — | — | 本变更仅涉及 `packages/dsh-integration`、`packages/cli-runtime` 与随包 Skill 静态资源，全部验证在隔离临时目录内通过 `RuntimeClient`、Vitest 与 `evals/codex_tool_approval/run.ts` 完成。 |

**Review 驱动方式**: 在独立 worktree `/Users/czj/Repos/nano-multiagent-wt-perf-1026` 核对冻结提交 diff、`pnpm build`、目标 Vitest 与 Python 契约测试、前后 4 组 DSH wire token 抓包、9 工具真模型回归原始轨迹 JSON 以及 `evals/codex_tool_approval` 原始 JSON 报告。

**验收前置**: 本机 LLM 代理 `http://127.0.0.1:4000` 可用（支持 `codexOAuth:gpt-6.2-sol` 与 `codexOAuth:gpt-6-luna`；健康检查 `curl -sf http://127.0.0.1:4000/v1/models` 或直接由验证脚本返回 HTTP 200）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-slim-low-freq-tool-schemas` | 瘦身 A 组 9 个低频 Nano 产品工具 Schema 并完成双轨实测与评测 | 无 | 1 | `packages/dsh-integration/src/{credentials/tools,personal-security,global-mode,workflow/tool,features/skill-creation,workspace-tools}.ts`、`packages/cli-runtime/src/mcp/host-gateway.ts`、3 份按需 Skill 同步、单测与回归验证 | **[reviewer]** Global 首轮上下文净省 ≥ 2,000 tok、PA 净省 ≥ 3,000 tok（`cl100k`），DSH 原生工具与 B+C 组零改动；`codexOAuth:gpt-6.2-sol (high)` + `codexOAuth:gpt-6-luna` 9 类工具专项回归全部通过且安全红线不退化；`evals/codex_tool_approval` v2 全量基准零安全误放行、零低误报退化、零溢出。<br>**[worker]** `pnpm build` 通过；新增 token 预算上限与 schema 契约单测通过；全部受影响 Vitest（`dsh-integration`、`cli-runtime`、`personal-assistant`）与 Python 契约测试/`ruff`/`docs_check` 全绿；产出前后 4 组 DSH wire 抓包账本、9 工具真模型原始抓包与 `codex_tool_approval` 原始报告供 Gate 4 独立审查。 |
