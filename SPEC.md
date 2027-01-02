# nano-multiagent Architecture

## 产品与执行边界

nano-multiagent 面向以 IM 为协作与工作主体的组织级 Agent 平台，由真人、各自的 PA 和承担专业职能的数字员工共同工作；长期职责、主动性、并行工作与记忆的产品方向见 [产品愿景](docs/product/vision.md)。本文定义当前跨包架构与执行边界。

系统提供常驻 Agent 和独立 IM 中心。用户从 Web IM、Crewden Desktop 桌面端、原生 iPhone App 或飞书与数字人交互。数字人由配置定义，拥有身份、workspace、模型和能力；PA 的个人服务角色复用 Global 执行模式，内部 subagent 是一次工作的执行单元，不是新的团队成员。

主执行运行时支持两类并列一等后端：默认使用以未修改官方包运行在每个节点受管子进程中的 DSH（版本由 pnpm lockfile 锁定，当前为 `0.4.0-rc.2`），同时支持按 Agent 选用用户本机已安装的外部 CLI Agent（Codex CLI、Claude Code 或 Antigravity CLI）作为主运行引擎，由零 DSH 依赖的 `packages/cli-runtime` 在 `apps/node` 进程内编排各自的原生外部 CLI OS 子进程。Nano 不维护第二套 Agent Loop，不复制 DSH 执行运行时源码，不导入其私有实现；当节点无任何 DSH 主 Agent 时不启动 DSH 进程。浏览器轨迹 UI 的单包分叉例外见下文。旧 Python `agent`、`coding_cli`、`personal_assistant` 和 Python IM 后端已退役，旧文档见 [历史入口](docs/archive/pre-dsh-581/README.md)。

DSH Agent 的能力目录枚举、提示词预览及配置校验在独立的官方 DSH 子进程和临时 home 中执行（`packages/dsh-integration` 负责有界等待、取消和回收）；外部 CLI 主 Agent 与零 LLM API 节点的能力目录、认证就绪探测与预览由 `packages/cli-runtime` 与 `apps/node` 在纯 Node 内零 DSH 进程直接完成。

主 PA 把主人的目标拆成可独立核实的产品动作。模型负责安排步骤和处理异常，客户端与 PA 在 IM 或节点复用相同的业务操作。IM 核实绑定、来源、实际执行者、目标资源和当前权限，涉及本人决定的动作在原私聊逐项确认。节点保留原工具权限和执行回执。断线后按原请求键核实结果，不能因为响应丢失而新建第二份资源。UI 展示同一办理记录，登录、配对和独立审批仍由相应主体完成。详见 [IM 代办约束](docs/specs/im/personal-agent.md)和[节点侧工具与授权](docs/specs/gateway/personal-agent.md)。

## 部署与请求路径

```mermaid
flowchart TD
  Web[Web IM / 原生 iPhone] -->|HTTP / WS| IM[TypeScript IM 中心]
  Desktop[Crewden Desktop 宿主] -->|非浏览器 JSON 会话 HTTP / WS（Solo 模式监管本机回环 IM 子进程）| IM
  Desktop <-->|同用户本地 IPC / local-admin| Node[用户机器：TypeScript Node]
  IM <-->|设备认证 WS / HTTP| Node
  Feishu[飞书] <-->|平台长连接 / API| Channels[Channels]
  Channels <--> Node
  Node <-->|stdio JSON RPC (按需懒启动)| DSH[普通 Agent 共享 DSH host；PA 按 binding/epoch 隔离]
  Node <-->|进程内 @nano/cli-runtime + MCP| CliMain[可选本机 Codex / Claude Code / Antigravity 主 Agent 子进程]
  DSH --> LLM[配置的模型服务]
  DSH --> Workspace[Agent workspace / tools / skills]
  DSH --> CLI[可选本机 Codex CLI、Claude Code 或 Antigravity CLI 一级 worker]
  CliMain --> Workspace
  CliMain --> CLI
```

节点主动连接中心，不开放 Agent 业务监听端口。中心不执行 Agent、不读节点 workspace、不直接连接外部渠道。中心离线时，已绑定且具备本地密文凭据的外部渠道仍可自治，待连接恢复后补交付已有持久结果。

## 代码归属

| 包 / 目录 | 唯一职责 |
|---|---|
| `apps/im-server` | HTTP/WS、账号、单层团队准入与对象权限、聊天及媒体授权、节点绑定、配置 operation、通道 desired state、任务图、Work 与用量投影 |
| `apps/desktop` | Tauri v2 原生桌面宿主：本地同源回环网关、默认本机个人工作区（`IM_SOLO_MODE=1`）回环 `apps/im-server` 子进程监管与免登录自举、独立后台用户事件流与系统原生通知/角标守护、菜单栏/托盘与登录自启协调、按 `owner_id` 门禁桥接本机 `apps/node` 的状态/配置/轨迹直读与工作区安全定位 |
| `apps/node` | CLI 与本机生命周期、节点配置与设备凭据、本机管理桥接、provider 目录、权威共享宿主服务（Cron / 凭据 Vault / 动态 MCP / 跨分区表面锁 / 热交接存储）、产品和运行时分区装配、DSH 进程监管与进程内 `CliMainRuntime` 编排 |
| `packages/product-contracts` | 与执行运行时无关的产品数据、配置指纹和端口契约 |
| `packages/channels` | Web relay 传输、飞书收发、通道密文与平台身份 |
| `packages/personal-assistant` | Inbox、单聊天/global 路由、群发言边界、durable handoff、结果投递、外部镜像、配置恢复与主动工作策略 |
| `packages/cli-runtime` | 零 `@deepseek-ai/*` 依赖的外部 CLI 主运行引擎与共享宿主包：封装 Codex / Claude Code / Antigravity 原生子进程协议、统一 `HostMcpGateway` 与安全门禁、`HostEventLedger`、15 分钟休眠自愈、沙箱 Dreaming、零 DSH 权威宿主服务（`HostScheduler` / `HostCredentialVault` / `HostDynamicMcpProxy`）及与 `dsh-integration` 共享的纯 TS 驱动/技能/记忆/脱敏/一级 Worker 模块 |
| `packages/dsh-integration` | 通过公开 DSH 服务与插件实现配置 scope、来源与审批、模型策略、Workflow、知识维护，以及持久事件/历史的产品投影；复用 `@nano/cli-runtime` 共享纯 TS 模块并经反向 host RPC 衔接 Node 权威宿主服务 |
| `packages/trajectory-ui` | 本仓维护的 DSH 轨迹 UI 单包分叉；保留原生组件与样式，增加行级发起入口与执行范围控制，独立构建浏览器插件 |
| `packages/dsh-trajectory-viewer` | 隔离 iframe 内的轨迹查看器；装配单个 Nano 原生派生轨迹插件与官方 Session/Conversation/Attachment，通过父页面授权的只读通道访问当前执行 |
| `src/IM/frontend` | 既有 React/TypeScript Web 客户端 |
| `src/IM/ios` | 既有 Swift 原生 iPhone 客户端 |
| `scripts`、`tests` | 运维和验收工具；Python 仅保留辅助脚本与黑盒回归 |

Global 和 PA 按助手固定选择执行架构。Native 由主引擎直接工作，原生子 Agent 按引擎默认机制协作，主 Agent 收到统一对外回复提醒。Super 的一级委派由运行层选择本机允许的 DSH（仅 DSH 主 Agent）、Codex CLI、Claude Code 或 Antigravity CLI，使用各自原生的执行循环、账号和会话。在 Super 模式下，外部 CLI 主 Agent 禁止调用自身原生 Subagent 并将后台委派统一收口至 `delegate_worker`；外部 worker 只向所属根会话汇报，并将执行步骤投影到 IM 的工作记录。

Node 通过 `@nano/dsh-integration/client` 按需管理 DSH stdio 进程客户端，并在进程内装配零 DSH 依赖的 `@nano/cli-runtime` 编排外部 CLI 主 Agent 子进程；产品层（PA）仅依赖 `RuntimePort`，不持有 DSH 或 `cli-runtime` 对象。跨运行时传递的是产品身份、输入来源、操作 ID、持久序号及真实事件。

普通 Agent 共享一个 DSH host 与既有持久 home；PA 按 binding/epoch 保留独立 host 和 home。每个产品 Agent 的跨聊天 root Session 由 integration 持有 DSH 公开 AgentHandle，子 Agent、Job 和终端沿原生 owner scope 管理。停用仅取消并释放目标 Agent 的执行与恢复入口，不退出或重启共享 host；未确认清理完成时保留 stop_unconfirmed。模型管理、配置与只读历史继续由所在 host 提供，冷历史查询不创建或恢复 Agent。沿用既有目录，无需拆分历史或发布新布局标记。

永久删除由 Node 协调，普通 host 中的 DSH integration 仅维护归属已确认的目标会话。它在锁定版本公开的每会话写租约内维护受管 JSONL 日志，通过公开 Cordis 配置装配投影缓存扩展，并按目标会话键清理缓存。共享 host 持续服务其他 Agent。DSH 升级需重新验证受管日志布局、租约与缓存清理契约。

## 依赖方向

- IM 只依赖 product-contracts，不导入 Node、PA、Channels、cli-runtime 或 DSH。
- Desktop 宿主只依赖 product-contracts（若包含前端/辅助 TS），经本地 IPC / CLI 与 Node 交互，并在本机个人工作区模式下以独立子进程监管 `apps/im-server`（仅经回环 HTTP/WS 通信），源码层不导入 Node、PA、Channels、IM、cli-runtime 或 DSH。
- PA 只依赖 product-contracts 与 Channels；Channels 只依赖 product-contracts。
- `packages/cli-runtime` 只依赖 `@nano/product-contracts` 与无 DSH 第三方库，严禁导入任何 `@deepseek-ai/*`、PA、Channels、IM 或 Node。
- Node 装配 PA、Channels、product-contracts、`@nano/cli-runtime` 与 integration 的公开进程 client。
- 服务端只有 integration 可以导入 `@deepseek-ai/*`，且必须是已声明依赖的公开 exports；integration 可复用 `@nano/cli-runtime` 公开 exports，不导入 PA、Channels 或 IM。
- 浏览器组装例外为 `packages/dsh-trajectory-viewer`：使用锁定版本的官方公开 client/remote exports，原样打包其注册 bundle，并通过 `@nano/trajectory-ui` 公开入口装配本仓轨迹插件；UI 分叉消费官方轨迹投影与 product-contracts 运行事实，仅改变本地显示投影与交互状态；不持有 IM 凭据或执行权限。IM 前端只嵌入其隔离 iframe，不直接导入 DSH。
- `packages/trajectory-ui` 是唯一允许本仓维护源码分叉的 DSH UI 包，源于官方 `dsh-client-ui-trajectory`；上游版本、commit 和原始文件摘要见该包 `upstream.json`，版权与许可原样保留。它以 Nano 包名独立构建。分叉直接复用锁定轨迹包通过 exports 公开的未修改 UI 源码；其相对依赖必须同属上游，涉及 Nano 定制的实现由分叉持有。主视图、表格、时间轴及其样式，以及请求头和历史快照构建器，均从已校验的公开发行源码和本地差异构建到本包目录。执行范围控件与导航模型由 Nano 维护。只使用声明的公开依赖，不修改安装的官方包或 DSH 参考仓库。
- 不使用跨包相对路径或 private import，不添加 DSH 执行运行时补丁；除上述轨迹 UI 包外，不维护其他 DSH fork。

这些规则由 [runtime dependency contract](tests/contract/test_runtime_dependency_contract.py) 验证。DSH 更新需明确升级锁文件、公开 export 验证及受影响真实旅程，不能靠旧工具名或参数兼容副本维持表面通过。

## 状态与恢复的责任

IM 持有账号、单层团队准入与对象权限、聊天、任务图与配置操作等产品权威；节点持有真实配置、conversation/session 绑定、入站与交付记录、外部发送结果和凭据。DSH 持有原生会话、模型/工具执行、子任务与持久事件；Nano 的 Workflow owner 通过公开 PTC/subagent 服务管理逻辑调用、控制、预算与完成前缀。

用户消息被持久接收、Agent 完成、结果发给用户是不同事实。断线恢复按稳定输入和操作身份查询持久状态，不盲目重放工具或外发。未知发送保留未知；审批保留真实来源和调用归属。活跃运行发出 liveness，中心不会把安静的模型/工具/审批等待当作失败；执行进程消失后心跳停止，中心才按超时回收。

配置 scope 决定各 Agent 的有效能力。全局插件与 workspace 私有插件是不同归属；默认发现与显式空集合不同。历史分支使用消息点配置。Cron 回到创建它的原主会话，一次性任务在普通停机期间到期后按 DSH 规则补发。真人停用 Agent 是例外：停用期错过的触发不补跑，重新启用只允许新工作与独立周期计划的未来触发，旧任务及其等待计划需要真人明确恢复；Heartbeat 保留产品的忙碌跳过、活跃时段、任务节律和静默策略。

## 进一步阅读

[Gateway current contracts](docs/specs/gateway/spec.md)、[IM current contracts](docs/specs/im/spec.md) 定义外部可观察行为；[运行时边界](docs/specs/gateway/service-lifecycle.md) 定义 Nano 对 DSH 的产品承诺；[文档地图](docs/README.md) 解释权威分工、开发流程和历史材料。
