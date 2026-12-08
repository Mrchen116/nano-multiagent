# Delta Spec: Gateway Agent Capabilities (`feat-873`)

> 目标契约: `docs/specs/gateway/agent-capabilities.md`

## REMOVED Requirements

### Requirement: 携程问道 Skill 随安装版本仅向 PA 默认提供

（原因：原独立随包 `tripai-skill` 已统一收敛入下方新增的单一 PA 国内生活生态入口 Skill `nano-pa-ecosystem`，避免默认 PA 同时暴露重复冲突的携程入口；原条款中的非 PA 不默认启用与用户已有自建 Skill 保持语义、以及携程已有有效本地凭证复用语义均已完整承接。）

## ADDED Requirements

### Requirement: PA 默认提供单一轻量国内生活生态入口 Skill，按需分层披露并按官方原生方式执行

Gateway SHALL 随安装版本仅向 PA 根会话默认提供单一轻量国内生活生态入口 Skill（`nano-pa-ecosystem`）：
- **零预装与作用域隔离**：默认仅提供极轻主目录索引与首批六项国内官方入口（高德地图、飞猪 FlyAI、携程问道、抖音官方 CLI、滴滴、美团跑腿）的按需分层披露指引；不预装任何第三方组件、不预挂载外部 MCP、不预置共享凭据，也不在 Nano 运行时封装第三方业务转发工具；非 PA 普通 Agent 与全部 Worker（DSH Worker 及外部 CLI Worker）均不默认启用或可见，用户已有自建 Skill 配置保持不变；PA 主人显式禁用名单继续生效。
- **官方原生执行与底座复用**：命中单家能力时仅加载该家指引并按官方原生协议执行（高德/滴滴等官方 MCP 经 `feat-892` 动态按需挂载与统一卡片交接凭据；飞猪/携程/抖音/美团跑腿等按官方 CLI/官方端点原生执行，携程缺失凭据复用 `feat-892` 受控凭据交付且优先安全复用本机已有有效个人凭证不回显明文；旅行场景飞猪与携程按需择一；已就绪能力静默复用不重复引导）。
- **诚实边界与安全底线**：如实区分目录可发现、本节点支持或受限、已安装配置、已授权与已验证可用五类状态；抖音扫码前必告个人账号、1 天有效期、Linux arm64 限制、较宽权限与不下载视频边界，且单条公开抖音链接仍由既有 `nano-social-tools` 独立承接；美团跑腿明确不冒充通用外卖或点评；官方支持下单即在既有工具审批边界内沿用官方流程，未经主人明确授权绝不产生真实扣款或履约订单；未覆盖领域不私自安装非官方社区包。

#### Scenario: PA 根会话默认具备单一轻量目录且零预装，非 PA 与 Worker 不可见，显式禁用生效
- **WHEN** PA 使用默认 Skill 配置启动，或非 PA 普通 Agent / PA 派出的 Worker 运行
- **THEN** PA 根会话默认发现单一 `nano-pa-ecosystem` 入口 Skill，且节点不预装六家第三方程序、不预挂载外部 MCP、不预置共享凭据，普通日常对话不受打扰
- **AND** 非 PA 普通 Agent 不默认启用该 Skill（用户已有自建 Skill 配置保持），所有 DSH 与外部 CLI Worker 均不可见该 Skill；PA 主人显式禁用后不再触发该入口

#### Scenario: 命中单家入口按需分层披露并走官方原生执行，已就绪静默复用且携程优先安全复用既有本地凭证
- **WHEN** 主人在 PA 对话中提出生活需求（如高德查天气路线、飞猪查景点、携程查行程）
- **THEN** PA 仅按需加载命中的单家指引并按官方原生方式执行（高德经 `feat-892` 动态挂载官方 MCP、飞猪直接运行官方 CLI、携程经受控固定官方端点调用），不经过自定义业务转发层，旅行场景飞猪与携程按需择一
- **AND** 已就绪能力直接静默复用不重复引导；若节点已有有效个人携程本地凭证，PA 优先安全复用而不将明文读入上下文

#### Scenario: 诚实区分五类就绪状态、保留抖音单链工具、严守未覆盖领域与未授权不履约边界
- **WHEN** 主人查询某入口就绪状态、触发抖音搜索/单链读取、美团跑腿、含下单能力的官方入口，或提出无官方个人接入的诉求
- **THEN** PA 如实反馈五类就绪阶段；抖音扫码前完整告知平台与权限限制，单条公开抖音链接继续由 `nano-social-tools` 独立承接；美团跑腿不冒充通用外卖或点评
- **AND** 对无官方个人接入诉求不安装非官方社区包；在未经主人明确授权的任何自动化或回归验证中绝不产生真实下单、扣款或履约行为

## MODIFIED Requirements

### Requirement: PA 内置 skill 启动自举

Gateway 随包提供 PA 产品说明书与当前产品定义的完整 Lark skill bundle。启动时，Gateway 以当前安装包原子同步至独立托管目录 `~/.nanoassistant/builtin-skills/`，按消费角色与门控边界分为 `root/`（7 个仅主 Agent 可见的管家/治理类：`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-agent-creation`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`）、`shared/`（其余领域/执行类，主 Agent 与所有 Worker 共享）、`personal/`（PA 根会话专属 `nano-pa-ecosystem`，仅 PA 根会话可见、对所有 Worker 与非 PA Agent 隐藏）与 `computer/`（`computer_use` Feature 门控的专属内置 Skill `nano-computer-use`）；不再将随包内置 Skills 复制写入 `~/.nanoassistant/skills/` 或 `~/.agents/skills/`。这些目录是产品托管资源，本地修改和旧版本额外文件（含旧随包 `tripai-skill`）不保留；用户自己的全局 Skill 位于 `~/.agents/skills/` 完全不受影响。新建与默认发现中，除随角色/模式及 Feature 门控声明为默认关闭的内置 Skill（如 `nano-computer-use`、非 PA 下的 `nano-pa-ecosystem`）外，其余随包内置 Skills 继续保持默认启用（`default_on`）并在设置页归入全局分组。资源刷新与飞书渠道调和均不改变 Agent 已保存的 Skill 禁用名单。绑定 Feishu channel 的 Agent 按单一禁用名单语义发现未被禁用的 Lark bundle，并默认沿用 Gateway 所在机器已登录的 Lark 用户身份；只有各 skill 的既有规则明确要求时才使用其他身份。

（说明：既有 Scenarios——`内置 Computer Use Skill`、`新安装发现产品说明书与完整 Lark bundle`、`升级刷新全部随包内置 skills`、`非内置用户 skill 保持不变`、`刷新失败保留旧完整目录并继续启动`、`backup 清理失败不遮蔽已切换的新版本`、`共享全局 root 的并发 Gateway 刷新保持完整版本`、`禁用名单不因资源刷新或飞书渠道调和改变`、`绑定飞书渠道的 Agent 默认发现完整 Lark bundle`、`用户明确请求独立 Lark 事件监听`——全部原样保留；下述 2 条为新增/修订 Scenario。）

#### Scenario: 升级自动收敛旧随包携程 Skill 且不残留重复入口
- **GIVEN** 节点托管目录 `~/.nanoassistant/builtin-skills/personal/` 中遗留旧版随包 `tripai-skill`
- **WHEN** 新版本 Gateway 启动完成内置 Skill 刷新
- **THEN** 托管目录 `personal/` 仅保留 `nano-pa-ecosystem`，旧随包 `tripai-skill` 自动清除，用户全局 `~/.agents/skills/` 中的自建 Skill 保持不变

#### Scenario: 7 个管家类内置 Skill 与 PA 专属生态入口均自动对所有 Worker 隐藏且独立目录可执行脚本
- **GIVEN** 一个 Global 主 Agent（含 PA）以及由其派出的 DSH 或外部 CLI Worker
- **WHEN** 检查主 Agent 与 Worker 可见的内置 Skills，并在 Worker 中读取内置共享 Skill 的参考文档或执行其脚本
- **THEN** `builtin-skills/root/` 下的 7 个管家类内置 Skill 对所有 Worker 均不可见，`builtin-skills/personal/` 下的 PA 专属 `nano-pa-ecosystem` 仅对 PA 根会话可见、对所有 Worker 与非 PA Agent 均不可见；`builtin-skills/shared/` 对主 Agent 与所有 Worker 均可见
- **AND** 不再向 `~/.nanoassistant/skills/` 或 `~/.agents/skills/` 写入任何随包内置 Skill 副本，脚本可从 `~/.nanoassistant/builtin-skills/` 直接执行

### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent

（说明：既有说明段与前 4 条 Scenario——`主会话工具选择不缩减完整事项执行能力`、`二级无额外产品身份`、`更新与恢复保持角色边界`、`按消费者角色加载指导`——全部原样保留；仅同步修订第 5 条 Scenario 中关于 `personal/` 对 Worker 可见的表述，使其与 `personal/` 改为 PA 根会话专属一致。）

#### Scenario: DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离
- **GIVEN** 当前 Agent 已启用某 Nano 插件工具，存在项目/全局 `.agents/skills/` 与 `~/.nanoassistant/builtin-skills/shared/` 中的 Skill，且主 Agent 拥有 IM 聊天、正式记忆与高权管理等专属工具
- **WHEN** 主 Agent 将任务分别派给 `dsh`、`codex`、`claude` 或 `antigravity` 一级 Worker
- **THEN** 所有 runtime 的 Worker 在 Agent 开启 `computer_use` 且由主人授权触发时均由宿主自动激活 `computer_use`（无需主 Agent 在派工参数中手工开关）、均能调用当前 Agent 已启用的 Nano 插件工具（不含 `dsh-agent-context` 上下文工具）并走宿主审批、均能发现与读取项目/全局标准 Skill 与 `builtin-skills/shared/` 内置共享 Skill（外部 CLI 原生扫描 `.agents/skills/` 时通过指令声明配合 `explicit_denylist` 边界），并均获得对等的通用端到端闭环职责引导（自行方案、执行、核验与按需组织自身内部帮手/独立复核，不写入针对单一沙箱报错的特化补丁）
- **AND** 主 Agent 专属三类工具（IM 聊天与发言、正式记忆与角色、`agent_creation`/`events`/`propose_event_source`/`plugin_manager`/`workflow`/`task_graph`/`schedule_*` 以及通用根工具 `external_credential`/`dynamic_mcp`）、7 个 `root_only` 内置 Skill 与 PA 根会话专属的 `builtin-skills/personal/` 对所有 Worker 统一不可见且不可通过派工参数开启
