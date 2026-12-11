# feat-928: 主 PA 查询名下助手时说明三态健康 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- `apps/im-server/src/personal-agent-management.ts`：主 PA 的 `list` / `get` 在这里组装。`list` 的 `node_online` 与 `get` 的 `node.online` 都只来自 `settingsConnection`（节点 WebSocket 是否仍是当前连接）。该文件不读 `agent_health`。
- `apps/im-server/src/agent-health.ts`：已有 `readAgentHealth` 与按观众裁剪的 `projectAgentHealthForViewer` / `projectFailureNoticeForPeerAgent`。发消息回执的 `resolveRecipientDeliveryStatus` 在节点离线时给 `offline_queued`，在节点在线且 `state === 'degraded'` 时给 `degraded` 和 `failure_category`。
- `packages/product-contracts/src/agent-health.ts`：`resolveAgentPresenceStatus` 是界面三态的单一合并（无节点状态 → 无展示；非 online → 离线；online 且 degraded → 运行异常；否则在线）。失败类别枚举与 `desensitizedFailureReason` 的中文说法已固定。
- `packages/product-contracts/src/im-gateway-results.ts`：`pa.agent.management` 的 `list` / `get` 结果契约。节点侧 `checkGatewayReply` 用它校验回执，校验失败会让这次调用对主 PA 失败。
- `packages/dsh-integration/src/personal-security.ts`：主 PA 常驻工具 `agent_management` 的说明。工具结果经 `JSON.stringify` 进入模型上下文。
- `packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`：按需加载的查看说明。`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 有一句“在线状态”，会随手册一起被模型读到。
- 测试落点：`apps/im-server/tests/personal-agent-management.test.ts`（真实 IM fixture 上的 list/get）、`packages/dsh-integration/tests/agent-management-context.test.ts`（生产运行时写出的模型请求）。

不改 `docs/changes/feat-730-message-replies/`，也不改引用回复的消息路径。

### 既有约束

- IM、PA、Channels 不 import DSH。健康合并放在已有的 product-contracts 纯函数；IM 只读取自己的 `agent_health` 并调用该函数。节点上的工具说明不反向依赖 IM。
- 界面优先级已经是离线 > 运行异常 > 在线。查询不能再做一套相反的判断。
- 主人界面可以看模型名、轮次和截断后的详情；非主人与对端 Agent 不能。`agent_management` 的消费者是主 PA（Agent），不是主人的设置页。
- 随包 Skill 与常驻工具说明属于模型可见契约。改变查看结果时必须同步这两处，避免工具结果和说明互相矛盾。
- 五端矩阵、change unit 归档与文档检查按 `docs/development/change-workflow.md` 执行。

### 可复用能力

- 用 `resolveAgentPresenceStatus`。输入的节点状态取 `nodes.status`（缺失视为 `offline`），与联系人、设置页头像和发送回执相同，不取实时 socket。不在管理模块里重写 if/else。
- 用 `readAgentHealth` 读取当前行。没有行或 `state !== 'degraded'` 时，在线连接得到在线。
- 失败类别沿用 `AGENT_FAILURE_CATEGORIES`。缺失或不认识的类别收成 `execution_failed`，与发消息回执的回退一致。
- 不用 `projectAgentHealthForViewer(..., isOwner=true)`。那条投影会把 `failed_model`、`detail`、`last_failure_turn_id` 交给主人界面。这次结果交给主 PA，应对齐对端 Agent 已经能看到的粒度：三态加上失败类别，不附模型名、原文、轮次、连续次数或失败时间。
- 不复用 `recipient_status` / `offline_queued`。那是“消息已收下但对方现在处理不了”的发送回执。查看不是发送，离线不应被说成排队。
- `node_online` 与 `node.online` 保持“电脑是否连着”的原义，供离线只读配置和写入前的在线判断继续使用。主人可见的三态用新的 `presence`，避免把旧布尔改义后让现有离线说明失效。

### 相关历史

- `feat-925` 建立了 list/get 与 `nano-agent-management`。它的“在线”就是节点连接。
- `feat-926` 建立了 `agent_health`、界面三态、发送回执和脱敏投影。查看路径当时没有接上。
- `feat-730` 仍是活动 unit，本 unit 不修改它的目录或引用回复实现。

## 架构总览

查看仍走现有 `pa.agent.management`。IM 在组装 list 项和 get 的 `node` 时，额外读该 Agent 的健康行，用界面同一函数得到 `presence`。只有 `presence === 'degraded'` 时附上 `failure_category`。模型看到的工具说明和按需 Skill 用同一套词：在线、离线、运行异常，以及与 `desensitizedFailureReason` 相同的六句中文。

```text
主 PA 调用 list/get
        │
        ▼
personal-agent-management
  settingsConnection ──► node_online / node.online（此刻能否读取或写入，原义保留）
  nodes.status ────────► resolveAgentPresenceStatus + readAgentHealth
                              │
                              ├─ 记录非 online → presence=offline（不附类别，即使行里是 degraded）
                              ├─ 记录 online 且 degraded → presence=degraded + failure_category
                              └─ 其余 → presence=online
        │
        ▼
契约校验后的回执 → 工具结果 JSON → 主 PA
```

## 关键决策

**列表项和详情的 `node` 都增加必填 `presence: online | offline | degraded`，仅在 degraded 时附 `failure_category`。** 主 PA 不能再只凭 `node_online: true` 判断“在线”。离线时省略类别，这样过期的 degraded 行不会被说成当前故障。实时连接布尔保持原义。

**`presence` 的节点输入用 `nodes.status`，与界面头像和发送回执相同。** 实时 `settingsConnection` 只继续回答“此刻能不能读职责、能不能写入”。两者会短暂不一致：IM 重启后、断开尚未写入 `nodes.status` 之前，界面圆点仍可能是上次记录，而实时连接已经没有。用户要求主 PA 和界面看到同一状态，所以圆点口径跟随 `nodes.status`（缺失视为离线），不跟随 socket。本 unit 不修改 `nodes.status` 的写入时机。工具说明要求向主人报告 `presence`；`node_online` 只用于说明此刻能否读取或保存。

**查询投影不包含主人界面才有的排查字段。** 主 PA 不是设置页。模型名、上游原文、轮次、连续失败次数和失败时间留在主人界面已有的投影里。失败类别使用既有六值枚举；Skill 用与界面相同的中文说法向主人解释。对非主人，Skill 继续禁止转述名下助手的运行细节和私有配置，服务端不把排查字段放进结果，避免主 PA 转发时带出这些字段。

**不新增查询动作，也不改 update / get_role 的结果。** 用户要的是查看。写入结果不冒充一份新的状态快照。

**常驻说明写短规则，类别人话放在按需 Skill。** 工具定义每次请求都在。说明必须在未加载 Skill 时也阻止把 degraded 说成在线，并点明类别是唯一原因字段。六句中文和“只对主人说”放在 `nano-agent-management`，避免把整份手册塞进常驻定义。手册里那句“在线状态”改成与三态一致的一句，避免两份说明冲突。

## 接口与数据流

`list` 的每个助手对象在现有字段旁增加：

- `presence`：`'online' | 'offline' | 'degraded'`
- `failure_category`：仅当 `presence` 为 `degraded` 时出现，取值为既有六类之一

`get` 的 `node` 在 `online` / `updating` 旁增加同样的 `presence` 与可选 `failure_category`。

结果契约用精炼规则卡住：degraded 必须有类别；online 与 offline 不得带类别。`checkGatewayReply` 会拒绝违反该规则的回执。

计算：

1. `nodeStatus = nodes.status`，空值按 `offline`。
2. `presence = resolveAgentPresenceStatus(nodeStatus, health)`。空状态已在上一步收成 `offline`，结果只有三态。
3. degraded 时类别取健康行里的合法枚举，否则 `execution_failed`。
4. `node_online` / `node.online` 仍是 `Boolean(settingsConnection(...))`。

`update`、`get_role`、`update_role` 的结果形状不变。

### 模型可见信息

消费者是根主 PA。普通 Global、子 Agent 与 Worker 仍然看不到这个工具和这份个人 Skill。

| 表面 | 何时进入上下文 | 本次变化 |
|---|---|---|
| 工具说明 | 主 PA 每次请求的工具列表，关闭工具后消失 | 写明 `presence` 三值、离线优先、degraded 才有 `failure_category`、不得把 degraded 说成单纯在线、不得补充模型名或原文 |
| Skill 正文 | 主 PA 按需加载 `nano-agent-management` 之后 | 三态与六句中文、离线覆盖历史异常、只在只有主人能看见的会话里说明、排查走已有设置页链接 |
| 工具结果 | 当次 list/get 的 JSON 文本 | 增加 `presence`；degraded 时增加类别；不含失败记录的 `failed_model`、`detail`、轮次、次数、失败时间。常规配置里的 `default_model` 等照旧返回 |
| 手册参考 | 加载 `nanoassistant-docs` 并读到该页时 | 查看一句改为三态，避免仍写“在线状态” |

加载、关闭和缓存前缀的生命周期不变：说明在工具列表里，Skill 仍是按需正文，结果只存在于当次工具消息。不写入记忆，不新增提醒。

主人在只有自己能看见的私聊里问“禅在线吗”时，模型在结果里应能直接读到例如 `presence: "degraded"` 与 `failure_category: "auth_failed"`，并按 Skill 说“运行异常，模型凭据失效或无权限”。节点状态记录不是 online 时读到 `presence: "offline"`，没有类别字段，即使健康行仍是 degraded。健康在线时读到 `presence: "online"`。同一次列表里三个助手可以各不相同。`default_model` 仍是配置字段，和失败记录里的模型名不是一回事。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更范围与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 不改浏览器界面或浏览器消费的 HTTP。头像三态仍由 feat-926 呈现。本次只改变主 PA 工具结果，出现在既有聊天气泡的文字里 |
| `Desktop (macOS)` | `platform-exempt` | 主窗口没有新的原生协议或界面。桌面端继续显示 feat-926 的三态；主 PA 的说明走同一工具结果 |
| `Desktop (Windows)` | `platform-exempt` | 同上，无 Windows 专有路径 |
| `iOS` | `platform-exempt` | 不改原生列表、横幅或失败卡片。原生三态仍按 feat-926 显示 |
| `Node (macOS / Windows / Linux)` | `shared` | 三系统上的节点共用 `packages/dsh-integration` 的工具说明，并把 IM 回执原样交给模型。无按操作系统分叉的宿主代码 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 真实旅程、模型理解与代码 | 主人从 Web 私聊询问时，主 PA 是否把健康在线、离线（含仍留着 degraded 记录）和在线但失败说成与界面相同的三态，并带上失败类别？同一次列表能否同时出现三种？失败记录里的模型名、原文和轮次有没有进入回复或请求，而常规配置里的默认模型仍在？接线是否从真实 IM 的 list/get 进入节点再进入模型请求？feat-730 是否未改？ | `product-journey-review` + `agent-context-review` + `change-code-review`（实施阶段，同一现场） | 用 `./scripts/e2e-up.sh --profile daily --wt <本 unit 目录>` 起隔离现场。测试模型目录按本机开发配置选择，不读生产聊天。在 Web 上以主人身份向主 PA 的私聊分别询问三名助手，并做一次混合列表。审查者亲读该现场的模型请求（locator 指向本机 llm 日志或 Work 轨迹中的原始请求）、模型回复和 `.e2e-daily.json`。请求里的 list/get 结果必须是这次真实 IM 返回并经节点校验后的正文，不能是测试里手写的 `product.call` 桩。`agent-management-context.test.ts` 只回归工具说明、Skill 正文和缓存前缀。没有可用模型凭据时，Context 与旅程结论为 inconclusive，阻断 Approved 和归档，不用夹具出站请求顶替已经看过回复 |

**关键旅程录屏**: 在同一 daily 现场录 1 条 Web 桌面视口（1440×900）的主人私聊：健康在线、电脑离线、电脑在线但运行异常，各问一次。不录修前对照，界面圆点不改。凭据或现场缺失导致录不成时，不把夹具请求写成录屏替代，并与上面的 inconclusive 一起阻断归档。

## 契约层增量 (delta-spec)

- `gateway/personal-agent`: `docs/specs/gateway/personal-agent.md` — 修改「主 PA 按主人明确指令查看与修改名下其他独立 Agent」中的查看场景（delta: `specs/gateway/personal-agent.md`）
- `im/personal-agent`: `docs/specs/im/personal-agent.md` — 修改「PA 查看与修改主人名下其他独立 Agent 遵守主人来源与既有配置边界」中的列表与详情场景（delta: `specs/im/personal-agent.md`）

不改包入口计数：两条都是原 Requirement 的修改，不新增标题。界面、中继和 Global 健康上报的现行条款已覆盖三态本身，本次不改那些文件。

## 风险与回退

- 新节点若先于 IM 升级，新契约要求 `presence` 而旧 IM 不给，list/get 回执校验失败，查看暂时不可用，写入不受影响。生产发布顺序是 IM 先于节点。IM 先升级时，旧节点忽略不认识的键，查看仍只看实时连接，直到节点升级。回退代码后新字段不再出现。
- 结果契约不是 strict object，未声明的键会原样进入模型上下文。`failed_model`、`detail`、`last_failure_turn_id`、`consecutive_failures`、`last_failure_at` 在 list 项和 get 的 `node` 上声明为不可出现。IM fixture 再用一个不会和 `default_model` 相撞的失败模型名断言这些键和原文缺席。
- 工具说明变长会改变主 PA 的工具列表字节。缓存前缀仍应在同一次开启状态下跨请求保持稳定，由现有上下文测试守卫，不把它当作三态行为已经成立的证据。

## 一次性部署迁移

无。`agent_health` 已存在，不迁移旧行，不新增表。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 daily 栈（IM、节点、Web） | 在该 worktree 执行 `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily --wt <本 unit worktree 绝对路径>` | `curl -fsS "$IM_URL/health"`；`.e2e-daily.json` 已写出且不含 token |

**Review 驱动方式**: 机械回归用 IM fixture 与上下文前缀测试。旅程和模型理解只用上面的 daily 现场：登录测试账号，打开主 PA 私聊，询问三态。三态造法：一名助手节点状态为 online 且无 degraded 行；一名把 `nodes.status` 置为 offline 并写入 degraded 健康行；一名保持 online 并写入带合法类别的 degraded 行，失败模型名使用与 `default_model` 不同的标记字符串。审查者从该现场的 llm 日志和 Work 轨迹读取真实请求与回复。所有依赖该现场的审查结束前不执行 `e2e-down.sh`。

**验收前置**: daily 现场按本机开发配置选择的测试模型目录，以及该目录对应的模型凭据。凭据不在仓库里。没有凭据时不能把夹具回复当成模型已经回答，审查结论为 inconclusive。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 查看结果带上与界面一致的三态 | 无 | 1 | `apps/im-server/src/personal-agent-management.ts`、`packages/product-contracts/src/im-gateway-results.ts`、`packages/dsh-integration/src/personal-security.ts`、`packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 及对应测试；归并时更新两份 delta 指向的 area | **[reviewer]** 在 daily 现场的主人私聊中：健康在线被说明为在线；节点状态离线且健康行仍是 degraded 时被说明为离线；节点状态在线且最近一轮失败时被说明为运行异常并带失败类别；同一次列表可同时出现三种。失败记录中的模型名、原文和轮次不出现在请求或回复里，常规配置中的默认模型仍在。真实 IM 的结果经节点进入该请求。没有这场观察则不判通过。feat-730 无改动。 **[worker]** IM fixture 覆盖三态、`nodes.status` 与实时连接不一致时 `presence` 跟随状态记录、以及失败模型标记缺席同时 `default_model` 仍在；契约拒绝离线带类别、degraded 缺类别，以及出现 `failed_model` 等禁止键。上下文测试只断言说明、Skill 和缓存前缀。文档与五端检查通过。 |
