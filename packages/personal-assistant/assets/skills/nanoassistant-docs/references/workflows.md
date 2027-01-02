# Workflow：多 Agent 协作任务

Workflow 用多个相互隔离的子 Agent 处理一项明确的大任务：例如并行调研后综合、从多个角度审查变更，或分阶段迁移和验证。它适合需要覆盖面、交叉核验或单个上下文难以容纳的工作；普通问答和小修改通常不需要它。

Workflow 会消耗比单次聊天更多的模型资源。因此 Agent 只会在你明确要求时使用，不会因为任务“看起来复杂”就自行启动。

## 启用与启动

1. 使用内置引擎 `dsh` 时，在 Agent 的设置中启用 `workflow` 工具并保存。它从该 Agent 下一轮新回复开始生效；未启用时，Workflow 命令和 `ultracode` 都不会出现。
2. 在聊天中直接说明意图，例如“用 Workflow 研究这个问题”“让多个 Agent 并行审查这组改动”或“用子 Agent 编排完成”。这让 Agent 可以据此规划并启动 Workflow。
3. 人工输入中包含 `ultracode` 也只为**当前请求**明确 opt-in；下一条任务仍按默认的逐次确认规则处理。自动 heartbeat、cron、webhook 或后台通知里的同一个词不会启动 Workflow。
4. 在输入框输入 `/` 可查看当前 Agent 提供的 Workflow 命令。`/deep-research <问题>` 是内置的深度调研 Workflow；已保存、对当前 Agent 可用的 Workflow 也会显示为各自的 slash 命令。实际列表以面板为准。

启动与子任务分别审核。启动被拒绝时不会创建后台运行。`single_thread` 交互会话可在聊天中确认启动，`global`（含 PA）遇到阻断时由主 Agent 接收原因。后台子 Agent 的操作未获自动放行时，阻断结果交回父 Agent，不会弹出子任务批准卡或等待用户点击。补充指令后仍须重新审核。

## 运行期间与完成后

Workflow 在后台运行。启动消息里的工具行显示“已启动”只表示编排已创建，并不表示任务已经完成；展开它可查看本次编排的输入脚本和启动信息。

- 输入 `/workflows` 查看当前会话的运行列表。
- 输入 `/workflows <run-id>` 查看一个运行的阶段、子 Agent、结果、错误、耗时、资源使用和诊断信息。
- 需要控制时使用 `/workflows <run-id> pause`、`resume` 或 `stop`；可以用 `/workflows <run-id> restart <ordinal>` 重启一个子 Agent；ordinal 是查询结果中稳定的逻辑调用序号。
- 完成、失败或停止时，Agent 会在原聊天发送一次普通总结。Web IM 的同一消息“过程”区域可展开查看原始结果、错误、run/task 标识、资源使用和恢复提示。

Workflow 不会为每一个中间子 Agent 消息刷屏；运行中想了解进度时，使用 `/workflows` 查询即可。页面也不会新增独立的 Workflow 面板，所有信息仍在原聊天、工具行和权限卡中。

禁用 `workflow` 后，下一轮不再提供专属命令，已有运行仍可回报终态。外部 CLI 与自定义 ACP 主引擎不支持 DSH Workflow。

Web IM 与已配置的外部聊天入口使用相同的启动、批准、查询和控制语义。Web IM 额外保留可展开的原始后台返回；外部聊天只收到普通文本总结。

## 保存与复用

已完成或正在运行的编排可以保存为可复用命令：

- `/workflows <run-id> save project [名称]` 保存到当前项目范围；
- `/workflows <run-id> save personal [名称]` 保存到个人范围。

保存后，名称会作为 slash 命令出现在可用它的 Agent 聊天中。保存并不自动执行；仍需由你选择或输入该命令。

## `ultracode` 与规模

当 Agent 启用了 Workflow，且当前模型支持 `xhigh` 推理档位时，`/effort` 候选会额外提供 `ultracode`。

- `/effort ultracode` 为**当前会话**打开高强度的持续 Workflow opt-in：后续实质性任务默认优先采用多 Agent 编排，因此会带来更高的时间和模型成本。这不同于在一条消息中写 `ultracode` 的单次 opt-in。
- 选择任一普通 `/effort <档位>` 会关闭该会话的 ultracode 模式；新会话也从 Agent 的默认设置开始。
- `/config workflowSizeGuideline <unrestricted|small|medium|large>` 可设置 Agent 后续 Workflow 的规模提示，未设置时为 `medium`。它是对编排规模的引导，不会替代你的明确 Workflow 授权。

群聊中从 slash 面板选择某个 Agent 的 `/effort ultracode` 候选时，选择显示该 Agent 来源的一项；输入框会保留对应的 @Agent 指向，避免把这一会话设置发送给群内其他 Agent。

## 脚本格式与预算

保存脚本使用 JavaScript `.js`，首行为 `// nano-workflow: {"name":"example","description":"说明"}`。主体可顶层 `await` 和 `return`，通过 `agent`、`parallel`、`pipeline`、`phase`、`log` 调用原生子 Agent；`workflow(name,args)` 允许一层嵌套并共享限额。脚本运行使用原生 PTC 和所选 sandbox；它不是网络安全隔离边界。

真人当前请求中的 `+500k`、`+2m` 为同一轮父子任务设置共享输出 token 目标，`budget.spent()` 与 `budget.remaining()` 查询结算用量。没有目标时不人为设置 token 上限。暂停只阻止新子任务派发，已运行的子任务可继续；重启某个 ordinal 会先收拢旧 attempt。终态 `resume` 创建新 run，按相同输入和有效配置复用连续完成前缀，不撤回已经完成的副作用。进程中断后不会自动重跑脚本。
