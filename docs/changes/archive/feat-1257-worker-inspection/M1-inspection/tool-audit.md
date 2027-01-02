# 同名产品工具核查

基线 `c2ecf50ab`。除本次修复的 `read_worker`，核查了 25 个同名宿主工具。**最接近的问题是 Super 的 `delegate_worker` 查不到可选模型与推理强度。** 另有授权、白名单和工作区隔离差异应优先单独处理。下列项目未在本单修改。

## 比较口径与证据

按同一角色、架构、工具选择和宿主依赖比较 Global、PA 和 SingleThread 根会话。下文 D、C、P 分别指 `packages/dsh-integration/src`、`packages/cli-runtime/src`、`packages/personal-assistant/src`，G 指 C 的 `mcp/host-gateway.ts`。行号按基线，可用 `git show c2ecf50ab:<仓库相对路径>` 复核。

- D 从 `capabilities.ts:113–128,169–193` 及各工具注册追到执行。外部从 C `runtime/catalog-inspector.ts:35–174` 经 `runtime/cli-main-runtime.ts:2519–2534,2591–2650` 到 G:732–763、816–842。调用时重查工具列表、执行安全门，结果脱敏并转为 MCP 内容和错误标记。Codex、Claude、Antigravity 和自定义 ACP 共用宿主，启动接线见 C `drivers/drivers.ts:498–524,605`、`drivers/acp-driver.ts:660–691`。
- Node 24.22.1 内存探针用已构建的 C `HostMcpGateway`，活动交互轮、空目录和空列表替身，接入无历史的 `LocalCliWorkers`。全开 PA Super 的 `listHostTools()` 共 25 项，另有独立 `nano-computer`，扣除 `read_worker` 后为 25 项。下文标注“实测”的是宿主调用或目录结果，其余为源码追踪。未启动供应商进程、访问真实凭据、操作桌面或写入定时任务。

## P1 建议优先核查权限与隔离

| 工具 | 观察和影响 | 复核位置 |
| --- | --- | --- |
| `dynamic_mcp` | D 按已授权槽的用途与保存的目标校验挂载。外部有人工审批，但挂载只核对调用传入的可选绑定，读取槽后未用已保存的用途和目标复核。需确保新挂载及恢复都受原授权限制。 | D `credentials/tools.ts:381–406`、`mcp/dynamic-mcp.ts:596–636`，G:1084–1113，C `credentials/host-dynamic-mcp.ts:440–451,492–506`、`credentials/host-credential-vault.ts:589–609`、`mcp/security-gate.ts:219–253` |
| `external_credential` | 清除时两端均有本地清除和卸载路径。D 另持久化待处理撤销并通知 IM `clear_fence`，返回卸载名单。外部直接返回 `{cleared}`，这条调用链未见同等中心通知。应复核旧授权卡状态和重试一致性。 | D `credentials/handoff-service.ts:786–865`，G:1046–1054，C `credentials/host-credential-vault.ts:778–806`，`apps/node/src/runtime-hosts.ts:46–67` |
| `computer_use` | 两端均有 browser/desktop、表面锁和审批。D 按根会话和席位取工作区，除 status/describe 外核对当前主人请求。外部节点按表面复用后端，目录取首个 Agent 的 workspace，截图可能写到别的工作区。外部只读观察也有差异，例如无人值守时 `list_apps` 可通过只读分支。应按会话复核归属与授权。 | D `computer/host.ts:318–323,607–652`，`apps/node/src/runtime-hosts.ts:73,237`，C `computer/host-computer-executor.ts:13–35`、`computer/desktop.ts:545–550,730–731`、`mcp/security-gate.ts:95–109,316–338`、`computer/computer-gate-executor.ts:116–140` |
| 工具白名单 | 外部只在名单非空时过滤。实测四种外部引擎配置关闭任务、定时等依赖，显式 `[]` 仍列出任务和定时，PA 还列出创建与管理。Codex、`acp:audit` 的 SingleThread 调用 `schedule_list` 到达调度替身，改成 `['read']` 即拒绝。任务和管理另有产品拦截，不能据此断言写入成功。外部还固定保留 SingleThread 读、搜、下载、发送及各模式记忆整理。反向差异是单选 `computer_use` 且 Feature 关闭或未保存时，外部目录实测隐藏该工具，D 按工具选择。 | D、C 注册入口见上，`packages/product-contracts/src/capabilities.ts:232–244,251–285`，G:1015–1020，P `global-agent.ts:1982–1985`、`personal-assistant.ts:471,485,517`。对照 `docs/specs/gateway/agent-capabilities.md:16–21,916–927` |

## P2 能力与调用方式

| 工具 | 观察和影响 | 复核位置 |
| --- | --- | --- |
| `delegate_worker` | D 提供 `list_runtimes(runtime?,search?)` 和选择提示。外部只列 start/send/stop/undelegate，实测传 `action=list_runtimes` 返回 `Unknown worker`。两端都校验派发选择，外部缺少派发前按需查询。D 用 label/message，外部 start 用 prompt、可省 label、另有 cwd，send 才兼容 message。 | D `global-mode.ts:22–128,167`，G:428–447、1023–1026，C `runtime/cli-workers.ts:422–468,519–525`、`runtime/cli-worker-policy.ts:33–59`、`runtime/prompt-builder.ts:111–113` |
| `external_credential`、`dynamic_mcp` | 随包 `nano-ecosystem/SKILL.md:39` 要求按 D 的 `dynamic_mcp(list)`、`external_credential(status)` 查询。外部实测两者均报不支持，反过来用 status、list 返回 servers、slots。D 挂载用平铺 transport 和 `${slot:…}`，外部用 mount_spec 和 `${credential:…}`。照搬高德、滴滴示例可能无法复用授权。外部另有 describe/call，供 MCP 工具列表未刷新时使用。 | D `credentials/tools.ts:59–116,219–266,329–378`，G:546–607、1035–1118，C `credentials/host-dynamic-mcp.ts:21,98–109`、`runtime/prompt-builder.ts:120–124` |
| `schedule_edit` | 两端都能更新、删除和通过 active 暂停或恢复。外部另有 pause/resume 别名及真正的 trigger，能立即投递并返回 triggered。D 未提供即时触发。需确认是否保留这项额外动作。 | D `features/cron.ts:237–281`，G:397–412，C `scheduler/host-scheduler.ts:268–349` |
| `send_user_message` | D 的公开消息参数含 task_cards，PA 交付也处理任务卡。外部代发 schema 禁止额外字段且未声明 task_cards，严格客户端无法按声明携带。此处只确认声明缺口。外部需当轮主人 request_ref，转发前去掉该字段，应保留身份校验。 | D `global-mode.ts:400–403`、`message-arguments.ts:4–17`，G:268–283、947–953，C `mcp/security-gate.ts:163–174`，P `personal-assistant.ts:626–644,811` |

## 其余核对与有意差异

- `task_graph` 两端具备 list/get/create/apply/delete，外部对无效参数和写入未确认另包错误。D 提示 list 禁传 target，外部明确支持，产品和 IM 可按会话筛选。D 还在 apply 成功有反馈时注入提醒，外部主要依赖回执和常驻提示。见 D `features/task-graph-schema.ts:16`、`features/task-graphs.ts:44–64`，C `mcp/task-graph-schema.ts:58–99`，G:343–346、930–946，P `global-agent.ts:1997–2023`，`apps/im-server/src/task-graphs.ts:574`。
- `memory_maintenance` 都有 status/run 和请求来源核验。D 可导入已登记旧备份，外部明确拒绝 importLegacy。见 D `knowledge/document-memory.ts:368–403`、G:415–426、967–985。此项属明确限制。
- `send_message` 均有公开发送、引用、本地附件、任务卡、交互和回执查询。D 补齐 OpenUI 协议常量，外部 schema 要求模型填写。Native 的原生内部通信、外部主引擎只派发外部 Worker、不同引擎审批形式和 MCP 传输包装按既有架构区分。见 D `message-arguments.ts`、`global-mode.ts:285–293,358–370`，G:112–125、241–267、1167–1185。
- `inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment`、`events`、`propose_event_source`、`read_handoff` 对照了动作、游标、附件和来源限制，未见另一项整类动作缺失。两端 Inbox 都按页补图，事件页上限由产品限制。见 D `global-mode.ts:211–228,241–284,370–390`、`harness-handoff.ts:14–34`，G:128–240、285–342、843–913、948–965，P `event-inbox.ts:5–7`。
- `personal_sources`、`agent_creation`、`agent_management`、`node_management` 的动作集与 PA 根身份限制均在，外部另核对交互轮和来源。见 D `personal-security.ts:683–755`、G:461–545、C `mcp/security-gate.ts:353–390`、P `global-agent.ts:1648–1651,1745–1756`。定时 `schedule_create`、`schedule_list`、`schedule_view` 的 RRULE、分页和按 ID 看详情均在，见 D `features/cron.ts:150–234`、G:348–395、C `scheduler/host-scheduler.ts:242–268,389–463`。
- 原生 read/skill、DSH 专用插件和上下文工具、运行中动态发现的第三方工具及子级专属入口不属于同名根宿主工具。供应商是否支持刷新、模型实际选用和真实投递未由本盘点验证。
