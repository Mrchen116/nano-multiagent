# 故障排查

先保留首个错误、当前 config 绝对路径和运行身份，再执行恢复。不要一遇到问题就重启全部服务，否则会丢失最有价值的因果证据。

按以下顺序排查：

1. 确认当前命令或客户端属于哪个安装或 checkout，Gateway 使用哪份 config，连接哪个 IM 地址。
2. 用 `/health` 检查 IM HTTP；再确认 Web IM 静态页面是否存在。
3. 交叉核对 `.gateway-state.json`、live process 和 `gateway.log` 是否属于同一 config 与同一次启动（桌面端可在节点设置页直接查看本机状态与日志）。
4. 查看节点是否已绑定、是否 online，以及日志中的 `ACTION`、`NEXT` 或第一个启动错误。
5. 最后走一次真实路径：登录、打开会话、发送消息、收到回复。

| 症状 | 优先检查与处理 |
|---|---|
| `/` 或 `/chat` 打不开 | 检查 IM 进程、8011 监听和 `/health`；端口占用时先确认占用者。 |
| 健康检查可达但页面不存在 | 检查 Web IM 静态构建是否随当前安装提供。 |
| Gateway 启动后立刻退出 | 阅读 `gateway.log` 第一个错误；核对实际配置路径与 IM 地址。使用内置 `dsh` 时检查模型登记和服务商协议。空节点或仅用外部 CLI / 自定义 ACP 时无需预配 LLM API。 |
| `gateway already running` | 使用同一 config 的 `restart`，不要再启动第二实例。 |
| `NOT RUNNING` / `STALE` | 用 `pnpm pa status --config <config-path>` 核对实例。`setup` / `pair` 默认按服务地址隔离，stop 使用与启动时相同的配置绝对路径；保留旧日志后重新启动。 |
| 浏览器要求绑定 | 按终端显示的设备绑定链接，用当前登录 owner 完成确认。 |
| 客户端显示 Gateway offline | 检查 Gateway 进程、IM WebSocket、节点页 `last_error`；恢复后验证消息往返。 |
| Agent 能力为空或接口 503 | 检查是否有旧 Gateway、重复 `node_id` 或目标 Gateway 尚未完成注册。 |
| 看不到 `proactive_planning` 或 `nano-proactive-care` | 检查该 Agent 工作模式是否为 `global`；`single_thread` 模式刻意隐藏这两项能力。 |
| 看不到 `nano-computer-use` 或无法关闭 `computer_use` 工具 | `nano-computer-use` 与「电脑操作」（`computer_use`）Feature 强绑定：关闭该 Feature 时会自动隐藏 Skill；若需单独关闭 `computer_use` 工具或 `nano-computer-use`，请先在 Features 中关闭「电脑操作」。 |
| 无法关闭 `cron_scheduling` 或相关定时工具 | 检查是否仍开启 `task_graph`（含依赖它的 `proactive_planning`），或存在未完成的 active 定时安排；先处理依赖或安排再关闭。 |
| 提示 `ROLE.md` 超限或读取失败 | 当前连接的 Agent Home 下的 `ROLE.md` 上限为 2,000 UTF-16 码元；检查文件权限与长度，缩减后经维护者确认保存或在配置页更新。 |
| 刚说“记住/忘掉”但长期记忆未立刻改动 | 文档记忆采用前台只读 + Dreaming 落盘机制；当轮会先遵守，可查 `memory_maintenance(action="status")` 的 `maintenance.backlog`（注意 `sourcesPending: false` 不代表无积压）或按主人要求运行 `memory_maintenance(action="run")`；若自动或手动整理失败/被阻断，Global/PA 助手可在既有 Work Dreaming 记录中直接查看失败原因。 |
| 看不到 `/workflows`、`/deep-research` 或 `ultracode` | 先确认主引擎为 `dsh`，且该 Agent 已在工具选择中启用 `workflow` 并成功保存，再在下一轮新回复打开 slash 面板；`ultracode` 还要求当前有效模型支持 `xhigh`。 |
| 工作区无法访问 | 确认运行节点、实际工作目录、磁盘挂载及运行账号权限。已有助手的工作区创建后固定，勿删除配置项以切换路径。 |
| Agent 不回复或 LLM 报错 | 核对实际 `default_model`、备用链、provider 协议、上游健康和本次 LLM 日志。助手头像的橙黄点表示在线但运行异常。管理者可点聊天失败提示旁的「···」查看工作记录、切换模型或检查引擎设置。确认不会重复执行后，点原提示旁的「重试」。 |
| 飞书保存后未连接 / 群普通消息未入上下文 / 无法收发文件 | 查看通道 runtime diagnostics、节点 online、App 凭据、Bot/长连接设置和权限；群背景消息需额外授权 `im:message.group_msg`，收发图片或通用文件附件需授予 `im:resource`（获取与上传图片或文件资源）并重新发布应用。 |
| 个人微信掉线、凭据失效或非本人发消息无回复 | 微信严格仅接收绑定者本人私聊；若上游提示已在别处重绑或凭据失效，在通道页重新扫码绑定并核对 runtime diagnostics。 |
| 产品回答与现场不一致 | 核对实际执行节点、安装版本、主 Agent 是否启用 `nanoassistant-docs` 以及实际加载的专题。内置 Skill 由节点在启动时按安装包刷新，手改托管副本会被覆盖。以核实的现场事实描述本机，明确指出与手册的差异。 |

恢复时只对目标 config 执行 stop/restart。状态文件中的 PID 未通过 live process birth 校验时，不要向该 PID 手工发信号。整套服务关闭时先停 Gateway，再停 IM；恢复后重新验证节点 online 和一次真实消息往返。
